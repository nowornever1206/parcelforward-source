// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import { dispatchExternalAlert } from "@/server/c/alerts";

// Audit 2026-12-06: Telegram, the webhook and e-mail must never get staff free text (it can hold a customer's name or phone).
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

test("free-text alerts leave the app as kind + code only; system texts keep their message", async () => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
  vi.stubEnv("TELEGRAM_CHAT_ID", "1");
  vi.stubEnv("ALERT_WEBHOOK_URL", "https://hook.test/x");
  const sent: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => { sent.push(init.body); return { ok: true }; }));
  await dispatchExternalAlert({ kind: "incident", subject: "BOX-1", message: "Sự cố hỏng ở BOX-1: khách Nguyễn Văn A 0909123456" });
  await dispatchExternalAlert({ kind: "cod_mismatch", subject: "O-1", message: "khác. gọi 0909123456" });
  expect(sent.length).toBe(4);
  for (const b of sent) expect(b).not.toMatch(/0909123456|Nguyễn/);
  expect(sent.join("")).toContain("BOX-1");
  sent.length = 0;
  await dispatchExternalAlert({ kind: "sla", subject: "O-2", message: "Đơn O-2 quá hạn kiểm" });
  expect(sent.join("")).toContain("Đơn O-2 quá hạn kiểm");
});
