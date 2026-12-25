import type { Db } from "../db";
import { asSystem, getSettings, num } from "../db";
import { C_STATUS, type CStatus } from "@/lib/c/labels";
import { inTx, iso, n, notifyMany } from "./core";

// Out-of-band notification delivery (Webhook / Telegram / Resend Email).
// Best-effort with awaited bounded concurrency + Next.js `after()` support so Vercel Serverless
// does not terminate mid-flight before external alerts finish. Configure via env:
//   - ALERT_WEBHOOK_URL (+ optional ALERT_WEBHOOK_SECRET)
//   - TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
//   - RESEND_API_KEY + ALERT_EMAIL_FROM + ALERT_EMAIL_TO (or per-partner email when passed)

export type OutboundAlert = {
  kind: string;
  subject?: string | null;
  message: string;
  agencyId?: number | null;
  toEmail?: string | null;
};

const CRITICAL_KINDS = new Set([
  "blocked",
  "missing",
  "box_held",
  "incident",
  "sla",
  "cod_cap",
  "cod_mismatch",
  "handover",
  "trip",
  "ellie_handed",
  "security", // unit 11: lockouts, owner sign-in from a new address, exports
]);

// These kinds carry staff free text (incident notes, block reasons, COD notes) that can hold a customer's name or phone.
// Telegram, the webhook and e-mail are third parties and an erase cannot recall what they got (audit 2026-12-06): they
// get the kind and the code only; the text stays in the app and in the in-app notification.
const FREE_TEXT_KINDS = new Set(["incident", "cod_mismatch", "blocked", "missing"]);
export const externalMessage = (a: OutboundAlert) =>
  FREE_TEXT_KINDS.has(a.kind) ? `Có cảnh báo "${a.kind}"${a.subject ? ` ở ${a.subject}` : ""}. Mở Harmony để xem chi tiết.` : a.message;

export async function dispatchExternalAlert(input: OutboundAlert): Promise<void> {
  if (!CRITICAL_KINDS.has(input.kind)) return;
  const alert = { ...input, message: externalMessage(input) };
  const webhook = process.env.ALERT_WEBHOOK_URL?.trim();
  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChat = process.env.TELEGRAM_CHAT_ID?.trim();
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const emailFrom = process.env.ALERT_EMAIL_FROM?.trim();
  const emailTo = (alert.toEmail ?? process.env.ALERT_EMAIL_TO ?? "").trim();

  const tasks: Promise<unknown>[] = [];

  if (webhook) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (process.env.ALERT_WEBHOOK_SECRET) headers["x-alert-secret"] = process.env.ALERT_WEBHOOK_SECRET;
    tasks.push(
      fetch(webhook, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...alert, at: new Date().toISOString() }),
        signal: AbortSignal.timeout(5000),
      }).then((r) => {
        if (!r.ok) console.warn(`[alerts] webhook HTTP ${r.status}`);
      }).catch((e) => console.warn("[alerts] webhook failed:", e instanceof Error ? e.message : e)),
    );
  }

  if (tgToken && tgChat) {
    const text = `[Harmony · ${alert.kind.toUpperCase()}]${alert.subject ? ` ${alert.subject}` : ""}\n${alert.message}`;
    tasks.push(
      fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: tgChat, text }),
        signal: AbortSignal.timeout(5000),
      }).then((r) => {
        if (!r.ok) console.warn(`[alerts] telegram HTTP ${r.status}`);
      }).catch((e) => console.warn("[alerts] telegram failed:", e instanceof Error ? e.message : e)),
    );
  }

  if (resendKey && emailFrom && emailTo) {
    tasks.push(
      fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${resendKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          from: emailFrom,
          to: [emailTo],
          subject: `[Harmony] Cảnh báo ${alert.kind}${alert.subject ? ` · ${alert.subject}` : ""}`,
          text: alert.message,
        }),
        signal: AbortSignal.timeout(5000),
      }).then((r) => {
        if (!r.ok) console.warn(`[alerts] resend HTTP ${r.status}`);
      }).catch((e) => console.warn("[alerts] resend failed:", e instanceof Error ? e.message : e)),
    );
  }

  if (tasks.length) await Promise.allSettled(tasks);
}

// Bounded-concurrency batch dispatcher (prevents Telegram / Resend 429 storms).
export async function dispatchExternalAlerts(alerts: OutboundAlert[], concurrency = 3): Promise<void> {
  const valid = alerts.filter((a) => CRITICAL_KINDS.has(a.kind));
  for (let i = 0; i < valid.length; i += concurrency) {
    await Promise.allSettled(valid.slice(i, i + concurrency).map((a) => dispatchExternalAlert(a)));
  }
}

// Background / cron SLA sweep (EGM #2 + #3 hardened):
//  - Uses `NOT EXISTS` directly inside SQL so rows > 100 are NEVER starved by already-alerted stuck rows,
//    eliminating 1,100+ N+1 deduplication queries under the advisory lock!
//  - Commits DB notifications FIRST, then awaits a single aggregated summary external alert per agency
//    post-commit (zero phantom pre-commit alerts, zero serverless early-freeze drops, zero 429 storms!).
export async function runSlaSweep(db: Db): Promise<{ alerted: number; checked: number }> {
  db = asSystem(db); // cron: every agency, no signed-in person (unit 10b)
  const postCommitLines: { agencyId: number | null; line: string }[] = [];

  // inTx: Web Push for the new rows goes out after commit (unit 07).
  const summary = await inTx(db, async (tx) => {
    const locked = (await tx.query<{ ok: boolean }>("select pg_try_advisory_xact_lock(727002) as ok")).rows[0]?.ok ?? true;
    if (!locked) return { alerted: 0, checked: 0 };

    const s = await getSettings(tx);
    const rules: [CStatus, number][] = [
      ["draft", num(s, "c_sla_declare_hours")],
      ["declared", num(s, "c_sla_pickup_hours")],
      ["picked_up", num(s, "c_sla_pickup_hours")],
      ["received", num(s, "c_sla_check_hours")],
      ["checking", num(s, "c_sla_check_hours")],
      ["blocked", num(s, "c_sla_blocked_hours")],
      ["checked", num(s, "c_sla_boxed_hours")],
      ["boxed", num(s, "c_sla_boxed_hours")],
      ["in_trip", num(s, "c_sla_transit_hours") || 72],
      ["handed", num(s, "c_sla_transit_hours") || 72],
    ];

    const toInsert: { agencyId: number | null; subject: string; message: string }[] = [];
    for (const [status, hours] of rules) {
      if (hours <= 0) continue;
      // Set-based NOT EXISTS skips already-notified orders so backlog orders #101+ are never starved.
      const { rows } = await tx.query<{ code: string; agency_id: number; updated_at: unknown }>(
        `select o.code, o.agency_id, o.updated_at
         from c_orders o
         where o.status = $1
           and o.ellie_handed_at is null
           and o.erased_at is null
           and o.updated_at < now() - ($2 || ' hours')::interval
           -- a draft whose link expired cannot be declared any more: nothing to chase
           and not (o.status = 'draft' and o.link_expires_at < now())
           -- every 4 hours for the first 3 reminders since the order last moved, then once a day
           -- (audit 21/11/2026: an abandoned order was announced every 4 hours forever)
           and not exists (
             select 1 from c_notifications n
             where n.kind = 'sla' and n.subject = o.code and n.created_at > now() - case
               when (select count(*) from c_notifications m where m.kind = 'sla' and m.subject = o.code and m.created_at >= o.updated_at) >= 3
               then interval '24 hours' else interval '4 hours' end
           )
         order by o.updated_at
         limit 100`,
        [status, String(hours)],
      );
      for (const r of rows) {
        const msg = `Cảnh báo SLA: Đơn ${r.code} dừng ở "${C_STATUS[status].vi}" quá ${hours} giờ (từ ${iso(r.updated_at)}).`;
        toInsert.push({ agencyId: n(r.agency_id), subject: r.code, message: msg });
        postCommitLines.push({ agencyId: n(r.agency_id), line: msg });
      }
    }

    const mins = num(s, "c_sla_handover_minutes");
    if (mins > 0) {
      const hs = await tx.query<{ id: number; agency_id: number | null; created_at: unknown }>(
        `select h.id, h.agency_id, h.created_at
         from c_handovers h
         where h.status = 'pending'
           and h.created_at < now() - ($1 || ' minutes')::interval
           and not exists (
             select 1 from c_notifications n
             where n.kind = 'sla' and n.subject = ('HO:' || h.id::text) and n.created_at > now() - interval '1 hour'
           )
         order by h.created_at
         limit 100`,
        [String(mins)],
      );
      for (const h of hs.rows) {
        const subj = `HO:${n(h.id)}`;
        const msg = `Cảnh báo SLA: Bàn giao #${n(h.id)} treo chờ xác nhận quá ${mins} phút.`;
        const ag = h.agency_id === null ? null : n(h.agency_id);
        toInsert.push({ agencyId: ag, subject: subj, message: msg });
        postCommitLines.push({ agencyId: ag, line: msg });
      }
    }

    // One insert; skipExternal: the sweep sends its own single summary alert below.
    await notifyMany(tx, toInsert.map((x) => ({ agencyId: x.agencyId, kind: "sla", subject: x.subject, message: x.message, skipExternal: true })));

    return { alerted: toInsert.length, checked: toInsert.length };
  });

  // Dispatch ONE aggregated summary alert post-commit (awaited so serverless never drops it!).
  if (postCommitLines.length && (process.env.ALERT_WEBHOOK_URL || process.env.TELEGRAM_BOT_TOKEN || process.env.RESEND_API_KEY)) {
    const preview = postCommitLines.slice(0, 15).map((x) => `• ${x.line}`).join("\n");
    const extra = postCommitLines.length > 15 ? `\n... và ${postCommitLines.length - 15} cảnh báo SLA khác trên bảng điều hành.` : "";
    await dispatchExternalAlert({
      kind: "sla",
      subject: `${postCommitLines.length} mục quá hạn SLA`,
      message: `${preview}${extra}`,
    });
  }

  return summary;
}
