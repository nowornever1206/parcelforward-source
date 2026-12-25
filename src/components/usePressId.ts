"use client";

import { useCallback, useMemo, useState } from "react";
import { newOpId } from "@/lib/c/offlineQueue";

// One id per money entry (security review 20/11/2026). The money ledgers cannot be edited or deleted, so a
// press that is retried after a lost reply (weak 4G, screen frozen) must not write the amount twice: the
// server records the id with the entry and ignores the same id again.
//  - The id stays the same while the user retries the SAME values.
//  - It changes as soon as any value changes (a corrected amount is a new entry, never swallowed).
//  - Call renew() after a success, so the next entry gets a fresh id.
export function usePressId(values: readonly unknown[]): [string, () => void] {
  const [round, setRound] = useState(0);
  const key = JSON.stringify(values);
  // A fresh random id whenever the values or the round change; same id for identical retries.
  // newOpId also works on plain-HTTP LAN tests, where crypto.randomUUID does not exist.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const id = useMemo(() => newOpId(), [key, round]);
  const renew = useCallback(() => setRound((r) => r + 1), []);
  return [id, renew];
}
