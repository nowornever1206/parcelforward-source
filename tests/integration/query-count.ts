import type { Db, Tx } from "@/server/db";

/**
 * Wraps a Db so every statement sent (inside or outside a transaction) is counted: one round trip each (T2).
 * rounds(): sequential round trips (critical path). A statement started after another finished may depend on it,
 * so its depth is one more than the deepest statement finished before it started; statements sent together
 * (Promise.all) share a depth.
 */
export function countQueries(db: Db): { db: Db; count: () => number; rounds: () => number; reset: () => void } {
  let n = 0;
  let done = 0; // deepest finished statement
  let max = 0;
  const step = async <T,>(send: () => Promise<T>): Promise<T> => {
    n++;
    const d = done + 1;
    max = Math.max(max, d);
    try {
      return await send();
    } finally {
      done = Math.max(done, d);
    }
  };
  const wrap = (q: Tx): Tx => ({ query: (sql, params) => step(() => q.query(sql, params)), exec: (sql) => step(() => q.exec(sql)) });
  const counted: Db = { ...db, ...wrap(db), transaction: (fn) => db.transaction((tx) => fn(wrap(tx))) };
  return { db: counted, count: () => n, rounds: () => max, reset: () => { n = 0; done = 0; max = 0; } };
}
