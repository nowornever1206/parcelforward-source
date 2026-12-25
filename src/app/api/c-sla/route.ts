import { logError } from "@/server/log";
import { NextResponse, type NextRequest } from "next/server";
import { safeEqual, sha256 } from "@/server/crypto";
import { runSlaSweep } from "@/server/c/alerts";
import { sweepUnfinishedUploads } from "@/server/c/media";
import { getDb } from "@/server/db";
import { currentUser } from "@/server/session";

export const maxDuration = 60;

// Background / cron SLA alert runner: checks all stuck orders & pending handovers, inserts deduplicated
// c_notifications, and dispatches aggregated post-commit Webhook/Telegram/Email alerts when configured.
// GET: Vercel Cron (Authorization: Bearer <CRON_SECRET>) only. POST: the secret (systemd timer) or a signed-in
// owner. Audit 21/11/2026: GET used to accept the owner's cookie, so any page could make the owner's browser run
// the sweep (a cross-site GET carries SameSite=Lax cookies; a cross-site POST does not).
async function handle(request: NextRequest, allowSession: boolean) {
  try {
    const auth = request.headers.get("authorization") ?? "";
    const secret = process.env.SLA_CRON_SECRET || process.env.CRON_SECRET || "";
    const bearerOk = Boolean(
      secret.length >= 16 &&
      auth.startsWith("Bearer ") &&
      safeEqual(sha256(auth.slice(7)), sha256(secret)),
    );
    if (!bearerOk) {
      if (!allowSession) return NextResponse.json({ error: "Không có quyền." }, { status: 403 });
      const user = await currentUser();
      if (!user || user.role !== "admin") {
        return NextResponse.json({ error: "Không có quyền." }, { status: 403 });
      }
    }
    const db = await getDb();
    const result = await runSlaSweep(db);
    // Unit 03: same timer (15 min on the VPS) deletes files of uploads that never finished.
    const uploads = await sweepUnfinishedUploads(db);
    return NextResponse.json({ ok: true, ...result, orphanUploadsRemoved: uploads.removed });
  } catch (err) {
    logError("api/c-sla", err);
    return NextResponse.json({ error: "Không chạy được quét SLA." }, { status: 500 });
  }
}

export const GET = (request: NextRequest) => handle(request, false);
export const POST = (request: NextRequest) => handle(request, true);
