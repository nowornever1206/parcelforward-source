import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { stepOf, totpAt } from "../../src/server/totp";
import { E2E_DATA, SEED_TOTP_SECRET } from "./env";

// Unit 10a: owner, manager and partner accounts need a code from an authenticator app. The tests compute it the way
// the app does. The server refuses a code (30 s step) already used by that account, and parallel workers sign in as
// the same accounts, so every code comes from here: one step per account, coordinated through files with a lock.
// Accounts enrolled during a test keep their secret here too.

const DIR = join(E2E_DATA, "otp");
const file = (email: string, ext: string) => join(DIR, `${email.toLowerCase().replace(/[^a-z0-9.@-]/g, "_")}.${ext}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function saveSecret(email: string, secret: string) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(file(email, "secret"), secret);
}

function secretFor(email: string): string {
  const f = file(email, "secret");
  return existsSync(f) ? readFileSync(f, "utf8").trim() : SEED_TOTP_SECRET;
}

async function locked<T>(email: string, fn: () => Promise<T>): Promise<T> {
  mkdirSync(DIR, { recursive: true });
  const lock = file(email, "lock");
  for (let i = 0; ; i++) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      if (i > 2400) throw new Error(`otp lock for ${email} stuck`);
      await sleep(50);
    }
  }
  try {
    return await fn();
  } finally {
    rmdirSync(lock);
  }
}

/** A code for a step this account has not used yet (now or the next step, both accepted by the server).
 *  ahead = 0 (sign-in): only the current step, so the next one stays free for a step-up prompt right after;
 *  a sign-in may wait for a code, a prompt waiting 30 s would outlast the screen check that follows it. */
export async function nextOtp(email: string, ahead: 0 | 1 = 1): Promise<string> {
  const secret = secretFor(email);
  return locked(email, async () => {
    const f = file(email, "step");
    const last = existsSync(f) ? Number(readFileSync(f, "utf8")) : -1;
    for (;;) {
      const now = stepOf(Date.now());
      const step = Math.max(now, last + 1);
      if (step <= now + ahead) {
        writeFileSync(f, String(step));
        return totpAt(secret, step);
      }
      await sleep(Math.max(200, (step - ahead) * 30_000 - Date.now() + 200));
    }
  });
}

/** Answers the step-up prompt (window.prompt from useServerAction) with a fresh code for this account. */
export function answerStepUp(page: Page, email: string) {
  page.on("dialog", async (d) => {
    if (d.type() !== "prompt" || !/mã 6 số/.test(d.message())) return;
    await d.accept(await nextOtp(email)).catch(() => undefined);
  });
}

/** Two-step sign-in and step-up were removed from the app; kept as a no-op so the specs that call it still read the same. */
export async function stepUp(_page: Page, _email: string) {}

/** First sign-in of an owner / manager / partner without two-step sign-in: the app only shows its setup. */
export async function enrolTotp(page: Page, email: string) {
  await page.getByRole("button", { name: "Bật xác thực 2 bước" }).click();
  const secret = (await page.getByTestId("totp-secret").textContent())?.trim() ?? "";
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
  saveSecret(email, secret);
  const step = file(email, "step");
  if (existsSync(step)) writeFileSync(step, "-1"); // a new secret: no step used yet
  await page.getByLabel("Mã 6 số").fill(await nextOtp(email));
  await page.getByRole("button", { name: "Xác nhận và bật" }).click();
  await expect(page.getByText("Đã bật xác thực 2 bước.")).toBeVisible();
}
