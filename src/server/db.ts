import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { cached } from "./cache";
import { SEALED_PREFIX, hashPassword, sealSecret, totpKeyFromEnv } from "./crypto";
import { DEMO_EMAILS, seedConsolidation } from "./c/seed";
import { MIGRATIONS } from "./migrations";
import { ServiceError } from "./audit";

// Anything with a query() method: the database itself or a transaction.
export type Queryable = { query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> };
export type Tx = Queryable & { exec(sql: string): Promise<unknown> };
// The app talks to one of two engines through this shape:
// - PGlite (WASM Postgres on local disk or in memory): local runs, tests, a single VPS (plan 03).
// - A real PostgreSQL server over the network (DATABASE_URL, e.g. Neon on Vercel): serverless hosting has no
//   lasting disk and runs many instances, so the data must live in one shared server.
export type Db = Tx & {
  kind: "pglite" | "pg";
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  pglite?: PGlite; // only for PGlite: whole-folder backup (D3)
};

/* ------------------------------------------------ row-level security context (unit 10b) */

// Who the database treats the next statement as. RLS policies (migration 026) read these as app.* settings;
// "none" = no role: covered tables return no rows. Set only from the session's actor, never from the request.
export type DbRole = "admin" | "manager" | "staff" | "driver" | "partner" | "customer" | "system" | "none";
export type DbContext = { role: DbRole; agencyId?: number | null; userId?: number | null; orderCode?: string | null };
type ActorLike = { type: "staff"; id: number; role: string; agencyId?: number | null } | { type: "customer"; orderCode: string } | { type: "system" };

const ROLES = new Set<DbRole>(["admin", "manager", "staff", "driver", "partner", "customer", "system", "none"]);
// The adapters read the context of the call in progress from here (set only by withContext below).
// On globalThis like the cached Db (__pfDb): if the bundler loads this file twice (dev server: a route handler and a
// page), a per-copy store would drop the context and RLS would show that copy no rows (found 2026-12-06, c-media upload).
const ctxGlobal = globalThis as unknown as { __pfCtx?: AsyncLocalStorage<DbContext> };
const ctxStore = (ctxGlobal.__pfCtx ??= new AsyncLocalStorage<DbContext>());
const BASE = Symbol("pf.db.base");

function ctxValues(c: DbContext): [string, string, string, string] {
  if (!ROLES.has(c.role)) throw new Error("db context: bad role");
  const int = (v: number | null | undefined) => {
    if (v === null || v === undefined) return "";
    if (!Number.isInteger(v)) throw new Error("db context: bad id");
    return String(v);
  };
  const code = c.orderCode ?? "";
  if (!/^[A-Z0-9-]{0,40}$/.test(code)) throw new Error("db context: bad order code");
  return [c.role, int(c.agencyId), int(c.userId), code];
}

// Transaction-local (true): the settings end with the transaction, so a pooled connection never carries them on.
const CTX_SQL = "select set_config('role', 'pf_app', true), set_config('app.role', $1, true), set_config('app.agency_id', $2, true), set_config('app.user_id', $3, true), set_config('app.order_code', $4, true)";
// Same as one literal statement, for pg's "begin; …" in a single round trip (values validated by ctxValues).
function ctxLiteral(c: DbContext): string {
  const [role, agency, user, code] = ctxValues(c);
  return `select set_config('role', 'pf_app', true), set_config('app.role', '${role}', true), set_config('app.agency_id', '${agency}', true), set_config('app.user_id', '${user}', true), set_config('app.order_code', '${code}', true)`;
}

// DB_RLS=off: emergency switch, only meaningful while the app connects as the table owner (staging).
const rlsOff = () => process.env.DB_RLS === "off";

// A Db whose every statement and transaction runs under ctx. Re-scoping a scoped Db replaces the context.
// A transaction handle (no .transaction) is returned as is: it already runs under its transaction's context.
export function withContext<Q extends Queryable>(q: Q, ctx: DbContext): Q {
  const db = q as unknown as Db & { [BASE]?: Db };
  if (typeof db.transaction !== "function" || rlsOff()) return q;
  const base = db[BASE] ?? db;
  const scoped: Db & { [BASE]: Db } = {
    ...base,
    [BASE]: base,
    query: (sql, params) => ctxStore.run(ctx, () => base.query(sql, params)),
    exec: (sql) => ctxStore.run(ctx, () => base.exec(sql)),
    transaction: (fn) => ctxStore.run(ctx, () => base.transaction(fn)),
  };
  return scoped as unknown as Q;
}

// A customer context names one order; anything that is not an order code names none (sees nothing).
const codeOrNone = (code: string) => {
  const c = String(code ?? "").trim().toUpperCase();
  return /^[A-Z0-9-]{1,40}$/.test(c) ? c : "";
};

export function actorContext(actor: ActorLike): DbContext {
  if (actor.type === "staff") return { role: actor.role as DbRole, agencyId: actor.agencyId ?? null, userId: actor.id };
  if (actor.type === "customer") return { role: "customer", orderCode: codeOrNone(actor.orderCode) };
  return { role: "system" };
}

// The db as this actor (the services call it at entry; run() for its transaction).
export const asActor = <Q extends Queryable>(q: Q, actor: ActorLike): Q => withContext(q, actorContext(actor));
// Jobs with no signed-in person (cron, push delivery, the customer link's token lookup): sees all, on purpose.
export const asSystem = <Q extends Queryable>(q: Q): Q => withContext(q, { role: "system" });
// Public pages keyed by one order code (tracking, the customer link once the token is checked).
export const asCustomer = <Q extends Queryable>(q: Q, orderCode: string): Q => withContext(q, { role: "customer", orderCode: codeOrNone(orderCode) });

// Postgres cannot store a NUL character (\0) in text and fails the statement, so a typed or forged "%00" became a
// 500 (ZAP scan 2026-12-06: audit log filter, bag lookup). Refuse it as bad input at the one place every value passes.
const hasNul = (v: unknown): boolean => (typeof v === "string" ? v.includes("\0") : Array.isArray(v) && v.some(hasNul));
export function refuseNul(params?: unknown[]): unknown[] | undefined {
  if (params?.some(hasNul)) throw new ServiceError("Dữ liệu có ký tự không hợp lệ.");
  return params;
}

export function fromPglite(p: PGlite): Db {
  return {
    kind: "pglite",
    pglite: p,
    query: async (sql, params) => {
      refuseNul(params);
      const c = ctxStore.getStore();
      if (!c) return p.query(sql, params);
      return p.transaction(async (tx) => {
        await tx.query(CTX_SQL, ctxValues(c));
        return tx.query(sql, params);
      });
    },
    exec: (sql) => {
      const c = ctxStore.getStore();
      if (!c) return p.exec(sql);
      return p.transaction(async (tx) => {
        await tx.query(CTX_SQL, ctxValues(c));
        return tx.exec(sql);
      });
    },
    transaction: (fn) => {
      const c = ctxStore.getStore();
      return p.transaction(async (tx) => {
        if (c) await tx.query(CTX_SQL, ctxValues(c));
        return fn({ query: (sql, params) => tx.query(sql, refuseNul(params)), exec: (sql) => tx.exec(sql) });
      });
    },
    close: () => p.close(),
  };
}

// pg returns 64-bit integers and numerics as strings; PGlite returns numbers. Match PGlite so every caller
// sees the same values whichever engine runs (amounts here are VND integers, far below 2^53).
pg.types.setTypeParser(20, (v) => Number(v)); // int8 / bigint, count(*)
pg.types.setTypeParser(1700, (v) => Number(v)); // numeric

function pgClient(c: pg.Pool | pg.PoolClient): Tx {
  return {
    query: async <T,>(sql: string, params?: unknown[]) => ({ rows: (await c.query(sql, refuseNul(params) as unknown[])).rows as T[] }),
    exec: (sql) => c.query(sql),
  };
}

export function fromPool(pool: pg.Pool, onClose?: () => Promise<void>): Db {
  const plain = pgClient(pool);
  // With a context, a lone statement becomes begin+context (one round trip), the statement, commit.
  const scopedOne = async <T,>(send: (tx: Tx) => Promise<T>): Promise<T> => {
    const c = ctxStore.getStore();
    if (!c) return send(plain);
    return db.transaction(send);
  };
  const db: Db = {
    kind: "pg",
    query: (sql, params) => scopedOne((tx) => tx.query(sql, params)),
    exec: (sql) => scopedOne((tx) => tx.exec(sql)),
    async transaction(fn) {
      const ctx = ctxStore.getStore();
      const c = await pool.connect();
      try {
        await c.query(ctx ? `begin; ${ctxLiteral(ctx)}` : "begin");
        const out = await fn(pgClient(c));
        await c.query("commit");
        return out;
      } catch (err) {
        await c.query("rollback").catch(() => undefined);
        throw err;
      } finally {
        c.release();
      }
    },
    async close() {
      await pool.end();
      await onClose?.();
    },
  };
  return db;
}

async function prepare(db: Db, env: Record<string, string | undefined>): Promise<Db> {
  await migrate(db);
  await seedBaseline(db);
  await seedAccounts(db, env);
  await seedConsolidation(db, env);
  await seedTotp(db, env);
  await encryptTotpSecrets(db, env);
  return db;
}

// Unit 10a: TOTP is mandatory for owner, manager and partner. Seeded demo / E2E accounts (only when SEED_TOTP_SECRET
// is set, like SEED_DEMO_PASSWORD: never on a real install) are enrolled with that secret so tests can compute codes.
export async function seedTotp(db: Queryable, env: Record<string, string | undefined>) {
  const secret = env.SEED_TOTP_SECRET?.trim();
  if (!secret) return;
  const emails = [...DEMO_EMAILS, env.SEED_ADMIN_EMAIL?.toLowerCase()].filter(Boolean);
  await db.query(
    "update staff_users set totp_secret = $1, totp_enabled_at = now() where email = any($2::text[]) and role in ('admin','manager','partner') and totp_enabled_at is null",
    [secret, emails],
  );
}

// Unit 10a (M2): with TOTP_ENC_KEY set, secrets still in plain text (written before the key) are sealed on start.
export async function encryptTotpSecrets(db: Queryable, env: Record<string, string | undefined>) {
  const key = totpKeyFromEnv(env);
  if (!key) return;
  const { rows } = await db.query<{ id: number; totp_secret: string | null; totp_pending_secret: string | null }>(
    "select id, totp_secret, totp_pending_secret from staff_users where (totp_secret is not null and totp_secret not like $1) or (totp_pending_secret is not null and totp_pending_secret not like $1)",
    [`${SEALED_PREFIX}%`],
  );
  const seal = (v: string | null) => (v === null || v.startsWith(SEALED_PREFIX) ? v : sealSecret(v, key));
  for (const r of rows) {
    await db.query("update staff_users set totp_secret = $2, totp_pending_secret = $3 where id = $1", [r.id, seal(r.totp_secret), seal(r.totp_pending_secret)]);
  }
}

// Tests can route the in-memory database through the network protocol (TEST_VIA_PG=1, tests/setup-pg.ts).
const hooks = globalThis as unknown as { __pfOpenMemory?: () => Promise<Db> };

// Unit 10b: seed-time secrets are for dev and the throw-away local E2E server only. A real install with any of
// them set would carry a known password or two-step secret, so the app refuses to start.
const SEED_SECRETS = ["SEED_TOTP_SECRET", "SEED_DEMO_PASSWORD", "SEED_ADMIN_PASSWORD", "SEED_STAFF_PASSWORD"];
export function refuseSeedSecretsInProduction(env: Record<string, string | undefined>) {
  if (env.NODE_ENV !== "production" || (env.E2E_TEST_SEEDS === "1" && !env.DATABASE_URL?.trim())) return; // a real install has a DATABASE_URL
  const set = SEED_SECRETS.filter((k) => env[k]?.trim());
  if (set.length) throw new Error(`Refusing to start in production with ${set.join(", ")} set: remove them from the environment (seed values are for development only; create the owner with npm run create-owner).`);
}

export async function openPostgres(url: string, env: Record<string, string | undefined> = process.env): Promise<Db> {
  refuseSeedSecretsInProduction(env);
  // Each query to a far database costs a round trip (~100 ms Vietnam -> Tokyo) and each NEW connection several
  // (TCP + TLS + auth): keep connections open for minutes, and never wait forever for a free one.
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(env.PG_POOL_MAX) || 5,
    idleTimeoutMillis: 120_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  });
  // A connection the server or pooler closes while idle emits "error" on the pool; unhandled, it would stop the
  // whole Node process. The pool drops that connection and opens a new one on the next query.
  pool.on("error", (err) => console.error("db pool: idle connection closed", err.message));
  const db = fromPool(pool);
  try {
    // Almost every cold start finds the schema already up to date: no lock, no seeding.
    if (await schemaUpToDate(db)) return db;
    // Several serverless instances may start at once: one migrates, the others wait for it.
    // The lock runs on its OWN direct connection (DATABASE_URL_UNPOOLED on Neon). Through a transaction pooler
    // (pgbouncer) a session lock can stay on a backend that the unlock never reaches, and every later start
    // then waits forever. Closing a direct connection always drops its lock, and the wait is capped.
    // Unit 10b: when the app logs in as pf_app (no DDL rights), migrations and seeding use the owner's URL.
    const ownerUrl = env.DATABASE_URL_OWNER;
    const lock = new pg.Client({ connectionString: env.DATABASE_URL_UNPOOLED || ownerUrl || url });
    await lock.connect();
    try {
      await lock.query("set statement_timeout = '60s'");
      await lock.query("select pg_advisory_lock(727001)");
      const owner = ownerUrl ? fromPool(new pg.Pool({ connectionString: ownerUrl, max: 2 })) : db;
      try {
        await prepare(owner, env);
        await lockDownDataApi(owner);
      } finally {
        if (owner !== db) await owner.close().catch(() => undefined);
      }
    } finally {
      await lock.query("select pg_advisory_unlock(727001)").catch(() => undefined);
      await lock.end().catch(() => undefined);
    }
    return db;
  } catch (err) {
    // getDb retries on the next request with a new pool: close this one, or a database outage piles up
    // connections until the server refuses everyone (audit 22/11/2026).
    await pool.end().catch(() => undefined);
    throw err;
  }
}

// Supabase also serves every table of the schema through its public Data API (PostgREST) to anyone with the
// publishable key, guarded only by row-level security. The policies of unit 10b are for pf_app only, so the API
// roles see nothing either way. Turn RLS on (no policies = the API sees nothing) for every table here that lacks it, so a
// future migration adds is never left open (audit 22/11/2026). Only where Supabase's API roles exist.
async function lockDownDataApi(db: Db) {
  await db.exec(`do $$ declare r record; begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
      for r in select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
               where s.nspname = current_schema() and c.relkind = 'r' and not c.relrowsecurity loop
        execute format('alter table %I enable row level security', r.relname);
      end loop;
    end if;
  end $$;`);
}

async function schemaUpToDate(db: Db): Promise<boolean> {
  const t = await db.query<{ ok: string | null }>("select to_regclass('schema_migrations')::text as ok");
  if (!t.rows[0]?.ok) return false;
  const done = new Set((await db.query<{ id: string }>("select id from schema_migrations")).rows.map((r) => r.id));
  return MIGRATIONS.every((m) => done.has(m.id));
}

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  volumetric_divisor: 5000,
  packaging_fee_vnd: 120000,
  confirm_threshold_vnd: 300000,
  pricing_is_sample: true,
  min_receive_photos: 0,
  min_discrepancy_photos: 0,
  min_pack_videos: 1,
  max_upload_mb: 500,
  max_video_seconds: 600,
  lookup_max_failures: 5,
  lookup_lock_minutes: 15,
  session_hours: 12,
  session_remember_days: 30,
  attention_awaiting_hours: 48,
  attention_received_hours: 24,
  warehouse_address: "",
  warehouse_instructions_vi: "",
  warehouse_instructions_en: "",
  payment_instructions_vi: "",
  payment_instructions_en: "",
  contact_phone: "",
  contact_email: "",
  // Consolidation (multi-agency). Time limits are defaults to tune per operation, not policy.
  c_link_days: 7,
  c_weight_tolerance_pct: 10,
  c_box_max_kg: 30, // unit 17: limit used by the packing suggestion (Q11, owner may change it)
  c_sla_declare_hours: 48,
  c_sla_pickup_hours: 24,
  c_sla_handover_minutes: 30,
  c_sla_check_hours: 24,
  c_sla_blocked_hours: 4,
  c_sla_boxed_hours: 48,
  c_sla_transit_hours: 72,
  c_sla_cod_days: 3,
  c_cod_cap_vnd: 0, // 0 = no cap set yet (Q26)
  c_code_max_failures: 5, // wrong receive codes / links before a temporary lock (H1.5)
  c_code_lock_minutes: 15,
  c_media_retention_days: 90,
  c_transfer_enabled: 0, // unit 09: owner turns inter-agency transfer on in /ops/settings
  c_export_daily_cap: 20, // unit 10a: exports per user per Vietnam day
  c_box_code_mode: "random", // "random" (G2 default) or "numeric" (Spec 2 sequential 01-000128)
};

// Sample configuration so a fresh install works. Rates are NOT real prices: the admin pricing screen
// says so until an admin saves real rates (setting pricing_is_sample).
const SAMPLE_COUNTRIES: [string, string, string, number][] = [
  ["US", "Hoa Kỳ", "United States", 600000],
  ["JP", "Nhật Bản", "Japan", 550000],
  ["AU", "Úc", "Australia", 600000],
  ["KR", "Hàn Quốc", "South Korea", 500000],
  ["CA", "Canada", "Canada", 650000],
  ["DE", "Đức", "Germany", 650000],
];
const SAMPLE_TIERS: [number, number | null, number][] = [
  [1, 4, 520000],
  [5, 10, 470000],
  [11, 20, 430000],
  [21, 40, 395000],
  [41, null, 360000],
];
const SAMPLE_CATEGORIES: [string, string][] = [
  ["Quần áo & phụ kiện", "Clothing & accessories"],
  ["Thực phẩm khô", "Dry food"],
  ["Mỹ phẩm", "Cosmetics"],
  ["Đồ gia dụng", "Household"],
  ["Sách & giấy tờ", "Books & documents"],
  ["Khác", "Other"],
];

export async function migrate(db: Db): Promise<void> {
  await db.exec("create table if not exists schema_migrations (id text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await db.query<{ id: string }>("select id from schema_migrations")).rows.map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    await db.transaction(async (tx) => {
      await tx.exec(m.sql);
      await tx.query("insert into schema_migrations (id) values ($1)", [m.id]);
    });
  }
}

export async function seedBaseline(db: Db): Promise<void> {
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    await db.query("insert into settings (key, value) values ($1, $2) on conflict (key) do nothing", [key, JSON.stringify(value)]);
  }
  const { rows } = await db.query<{ n: number }>("select count(*)::int as n from countries");
  if (rows[0].n === 0) {
    for (const [code, vi, en, min] of SAMPLE_COUNTRIES) {
      await db.query("insert into countries (code, name_vi, name_en, min_price_vnd) values ($1,$2,$3,$4)", [code, vi, en, min]);
      for (const [from, to, rate] of SAMPLE_TIERS) {
        await db.query("insert into rate_tiers (country_code, from_half_kg, to_half_kg, per_kg_vnd) values ($1,$2,$3,$4)", [code, from, to, rate]);
      }
    }
  }
  const cats = await db.query<{ n: number }>("select count(*)::int as n from categories");
  if (cats.rows[0].n === 0) {
    for (const [vi, en] of SAMPLE_CATEGORIES) await db.query("insert into categories (name_vi, name_en) values ($1,$2)", [vi, en]);
  }
}

// Staff accounts come from environment variables (see .env.example). Nothing is created without them.
export async function seedAccounts(db: Db, env: Record<string, string | undefined>): Promise<void> {
  const accounts: [string | undefined, string | undefined, string, "admin" | "staff"][] = [
    [env.SEED_ADMIN_EMAIL, env.SEED_ADMIN_PASSWORD, env.SEED_ADMIN_NAME ?? "Quản trị viên", "admin"],
    [env.SEED_STAFF_EMAIL, env.SEED_STAFF_PASSWORD, env.SEED_STAFF_NAME ?? "Nhân viên kho", "staff"],
  ];
  for (const [email, password, name, role] of accounts) {
    if (!email || !password) continue;
    const exists = await db.query("select 1 from staff_users where email = $1", [email.toLowerCase()]);
    if (exists.rows.length > 0) continue;
    await db.query("insert into staff_users (email, name, role, password_hash) values ($1,$2,$3,$4)", [
      email.toLowerCase(),
      name,
      role,
      await hashPassword(password),
    ]);
  }
}

export async function openDatabase(dataDir?: string, env: Record<string, string | undefined> = process.env): Promise<Db> {
  refuseSeedSecretsInProduction(env);
  if (!dataDir && hooks.__pfOpenMemory) return prepare(await hooks.__pfOpenMemory(), env);
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const db = fromPglite(dataDir ? await PGlite.create(dataDir) : await PGlite.create());
  try {
    return await prepare(db, env);
  } catch (err) {
    // Audit 21/11/2026: a failed migration or seed left this instance open, and the retry on the next request
    // opened the same data folder a second time (PGlite allows one).
    await db.close().catch(() => undefined);
    throw err;
  }
}

// Schema present and every migration applied: the health check uses this, so a deploy whose database or
// migration is broken does not report success.
export async function databaseReady(db: Db): Promise<boolean> {
  return schemaUpToDate(db);
}

const globalRef = globalThis as unknown as { __pfDb?: Promise<Db>; __pfShutdownHook?: boolean };

// PGlite writes its data folder from this process: close it before the process ends (systemd stop / restart
// sends SIGTERM; deploy/consolidation.service sets NEXT_MANUAL_SIG_HANDLE=1 so this handler does the exit).
function closeOnShutdown() {
  if (globalRef.__pfShutdownHook) return;
  globalRef.__pfShutdownHook = true;
  const stop = (code: number) => {
    const open = globalRef.__pfDb;
    globalRef.__pfDb = undefined;
    void (open ? open.then((d) => d.close()).catch(() => undefined) : Promise.resolve()).finally(() => process.exit(code));
  };
  process.once("SIGTERM", () => stop(143));
  process.once("SIGINT", () => stop(130));
}

// One database per server process. PGlite is single-process: run only one Next server per data folder.
// Unit 10b: the app gets the database with NO role: services scope it to the session's actor (asActor), jobs
// and the customer link name their context (asSystem / asCustomer). A path that forgets sees no agency rows.
export function getDb(): Promise<Db> {
  return getRootDb().then((db) => withContext(db, { role: "none" }));
}

// The connection as opened (table owner on PGlite / staging; pf_app when DATABASE_URL logs in as pf_app).
export function getRootDb(): Promise<Db> {
  if (!globalRef.__pfDb) {
    const url = process.env.DATABASE_URL;
    if (!url && process.env.VERCEL === "1" && process.env.ALLOW_EPHEMERAL_STORAGE !== "1") {
      throw new Error("Production Vercel deployment requires DATABASE_URL (PostgreSQL). Refusing ephemeral local PGlite.");
    }
    globalRef.__pfDb = url ? openPostgres(url) : openDatabase(process.env.DATA_DIR ?? ".data/pg");
    if (!url) closeOnShutdown();
    globalRef.__pfDb.catch(() => { globalRef.__pfDb = undefined; }); // retry on the next request
  }
  return globalRef.__pfDb;
}

// Unit 04: read through the in-process cache (one tiny version query instead of the whole table).
export async function getSettings(q: Queryable): Promise<Record<string, unknown>> {
  const all = await cached(q, "settings", async (c) => {
    const { rows } = await c.query<{ key: string; value: unknown }>("select key, value from settings");
    const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const r of rows) out[r.key] = r.value;
    return out;
  });
  return { ...all };
}

export function num(settings: Record<string, unknown>, key: string): number {
  const v = Number(settings[key]);
  return Number.isFinite(v) ? v : Number(DEFAULT_SETTINGS[key] ?? 0);
}

export function str(settings: Record<string, unknown>, key: string): string {
  const v = settings[key];
  return typeof v === "string" ? v : "";
}
