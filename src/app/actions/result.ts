import { logError } from "@/server/log";
import { ServiceError } from "@/server/audit";

// retry: the refusal is not about the request itself (session expired, unexpected server fault), so an
// offline replay keeps the operation queued and stops instead of reporting a conflict (unit 08).
// stepup: the action needs a fresh two-step code first (unit 10a); the screen asks for it and tries again.
export type ActionResult<T = null> = { ok: true; data: T } | { ok: false; error: string; retry?: true; stepup?: true };

// Turns service errors into a message for the screen; anything unexpected is logged on the server
// and replaced by a generic message so no internals reach the browser.
export async function safe<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof ServiceError) {
      if (err.code === "auth") return { ok: false, error: err.message, retry: true };
      return err.code === "stepup" ? { ok: false, error: err.message, stepup: true } : { ok: false, error: err.message };
    }
    if (err && typeof err === "object" && "digest" in err) throw err; // Next.js redirect / notFound
    logError("actions/result", err);
    return { ok: false, error: "Có lỗi xảy ra. Vui lòng thử lại.", retry: true };
  }
}
