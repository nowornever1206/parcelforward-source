// Logs an unexpected error without personal data. A database error's message and detail hold the row's
// values (e.g. `Key (phone)=(0912…) already exists`), so for those only the SQLSTATE code and the names of the
// constraint, table and column are written.
export function logError(where: string, err: unknown): void {
  const e = (err ?? {}) as Record<string, unknown>;
  if (typeof e.code === "string" && "severity" in e) {
    console.error(where, { db: e.code, constraint: e.constraint, table: e.table, column: e.column, routine: e.routine });
  } else console.error(where, err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : typeof err);
}
