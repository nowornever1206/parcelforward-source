"use client";

import { useSyncExternalStore } from "react";

// False while the page is server-rendered HTML that React has not taken over yet, true after.
//
// Why (iPhone test run 20/11/2026): pages show before their JavaScript has started. Text typed into a field in
// that gap was wiped when React took over (controlled fields are reset to their state, which is still empty):
// a customer opening the link from Zalo on slow 4G could type a phone number and watch it vanish. Fields are
// read-only (checkboxes disabled) until this turns true, usually well under a second, so nothing typed is lost.
const subscribe = () => () => {};
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
