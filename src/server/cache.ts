import type { Queryable } from "./db";

// Unit 04: shared configuration (settings, routes, agencies, Ellie price tables) kept in this process's memory.
// Never put anything per user or with personal data in here: it is served to every request.
// Each read costs one tiny query on config_version (migration 022), so it stays correct with several server
// processes: a write anywhere bumps the version in its own transaction. The version is read BEFORE the data, so a
// copy is never filed under a version newer than its contents.
const store = new Map<string, { v: string; value: unknown }>();

function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) freeze(v);
  }
  return value;
}

export async function cached<T>(q: Queryable, key: string, load: (q: Queryable) => Promise<T>): Promise<T> {
  const v = (await q.query<{ v: string }>("select id::text || ':' || v as v from config_version")).rows[0]?.v;
  const hit = store.get(key);
  if (v && hit?.v === v) return hit.value as T;
  const value = freeze(await load(q));
  if (v) store.set(key, { v, value });
  return value;
}

/** For tests: what is held (keys only). */
export const cacheKeys = () => [...store.keys()];
