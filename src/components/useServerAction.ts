"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ActionResult } from "@/app/actions/result";
import { cStepUp } from "@/app/actions/twostep";

// Unit 10a (H3): the server asks for a fresh two-step code; ask once, send it, then retry the action once.
export async function withStepUp<T>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  const res = await fn();
  if (res.ok || !res.stepup) return res;
  const code = window.prompt(`${res.error} (mã có hiệu lực cho các thao tác trong 5 phút)`);
  if (!code) return { ok: false, error: "Chưa nhập mã xác thực, thao tác chưa được thực hiện." };
  const ok = await cStepUp(code.trim());
  return ok.ok ? fn() : { ok: false, error: ok.error };
}

// Calls a server action, shows its error message, and reloads the page data on success.
export function useServerAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // reload = false: the caller updates the screen itself from the result (scans, unit 02).
  async function run<T>(fn: () => Promise<ActionResult<T>>, ok?: (data: T) => void, reload = true): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await withStepUp(fn);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return false;
    }
    ok?.(res.data);
    // A queued op (unit 08) changed nothing on the server yet, and a reload while offline lands on the offline page.
    const queued = typeof res.data === "object" && res.data !== null && (res.data as { queued?: unknown }).queued === true;
    if (reload && !queued) router.refresh();
    return true;
  }

  return { busy, setBusy, error, setError, notice, setNotice, run, refresh: () => router.refresh() };
}
