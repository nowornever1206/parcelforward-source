import type { Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { open } from "./helpers";
import { answerStepUp, nextOtp } from "./totp";

// Shared by the demo tours (zz-*.spec.ts): on-screen captions, and sign-in from the entry page.
export const pause = (p: Page, ms = 3200) => p.waitForTimeout(ms);

export async function caption(p: Page, ok: boolean | null, text: string) {
  await p.evaluate(([flag, t]) => {
    document.getElementById("tour-cap")?.remove();
    const d = document.createElement("div");
    d.id = "tour-cap";
    d.textContent = (flag === null ? "" : flag ? "✓ " : "✗ ") + t;
    Object.assign(d.style, {
      position: "fixed", top: "8px", left: "8px", right: "8px", zIndex: "99999", padding: "10px 14px",
      borderRadius: "10px", font: "600 15px/1.35 system-ui, sans-serif", color: "#fff", pointerEvents: "none",
      background: flag === null ? "#0f3d5e" : flag ? "#17803d" : "#b42318", boxShadow: "0 4px 14px #0004",
    });
    document.body.appendChild(d);
  }, [ok, text] as const);
}

// Go to a screen, report what really happened (landed there, or sent away).
export async function visit(p: Page, path: string, allowed: string, blocked: string) {
  await open(p, path).catch(() => {});
  const stayed = new URL(p.url()).pathname === path && !(await p.getByText(/không có quyền|không tìm thấy/i).count());
  await caption(p, stayed, stayed ? allowed : blocked);
  console.log(`[tour] ${path} → ${new URL(p.url()).pathname} ${stayed ? "OPEN" : "BLOCKED"}`);
  await pause(p);
}

// Sign in the way a user does: sign-in page → email, password (+ 2-step code).
export async function enter(p: Page, email: string, who: string) {
  await open(p, "/login");
  await caption(p, null, `Trang vào chung. ${who} điền email và mật khẩu.`);
  await pause(p, 2500);
  await p.getByLabel("Email").fill(email);
  await p.getByLabel("Mật khẩu").fill(DEMO_PASSWORD);
  await caption(p, null, "Nhập email + mật khẩu. Owner, quản lý, đối tác còn thêm mã 2 bước.");
  await pause(p, 2500);
  await p.getByRole("button", { name: "Đăng nhập" }).click();
  const otp = p.locator("#login-otp");
  const home = /\/(ops|partner)(\/password)?$/;
  await Promise.race([p.waitForURL(home), otp.waitFor()]);
  if (await otp.isVisible()) {
    await otp.fill(await nextOtp(email, 0));
    await p.getByRole("button", { name: "Đăng nhập" }).click();
    await p.waitForURL(home);
  }
  answerStepUp(p, email);
  await p.waitForSelector('html[data-hydrated="true"]');
}

