import { hashPassword } from "../crypto";
import type { Queryable } from "../db";

// A sample route so a fresh install works. The per-kg rate is a SAMPLE (flagged rate_is_sample) and
// must be replaced by the real consolidation rate before real use.
const SAMPLE_ROUTE = { code: "HN-HCM", name: "Hà Nội → TP.HCM", divisor: 5000, rate: 10000 };

// Demo agencies and accounts for trying the consolidation flow, created only when
// SEED_DEMO_PASSWORD is set (development / tests). All demo accounts share that password.
const DEMO_AGENCIES: [string, string][] = [["01", "Đại lý 01 (demo)"], ["02", "Đại lý 02 (demo)"]];
const DEMO_USERS: { email: string; name: string; role: string; agency: string | null }[] = [
  { email: "owner@demo.test", name: "Chủ hệ thống", role: "admin", agency: null },
  { email: "ql01@demo.test", name: "Quản lý ĐL01", role: "manager", agency: "01" },
  { email: "kho01@demo.test", name: "Kho ĐL01", role: "staff", agency: "01" },
  { email: "tx01@demo.test", name: "Tài xế ĐL01", role: "driver", agency: "01" },
  { email: "ql02@demo.test", name: "Quản lý ĐL02", role: "manager", agency: "02" },
  { email: "kho02@demo.test", name: "Kho ĐL02", role: "staff", agency: "02" },
  { email: "tx02@demo.test", name: "Tài xế ĐL02", role: "driver", agency: "02" },
  { email: "xegom@demo.test", name: "Tài xế xe gom", role: "driver", agency: null },
  { email: "doitac@demo.test", name: "Đối tác trung chuyển", role: "partner", agency: null },
];

export const DEMO_EMAILS = DEMO_USERS.map((u) => u.email);

export async function seedConsolidation(db: Queryable, env: Record<string, string | undefined>): Promise<void> {
  const routes = await db.query<{ n: number }>("select count(*)::int as n from routes");
  if (routes.rows[0].n === 0) {
    await db.query("insert into routes (code, name, divisor, rate_per_kg_vnd, rate_is_sample) values ($1,$2,$3,$4,true)", [
      SAMPLE_ROUTE.code, SAMPLE_ROUTE.name, SAMPLE_ROUTE.divisor, SAMPLE_ROUTE.rate,
    ]);
  }
  // Plan 11: international orders go to Ellie; freight is quoted by hand, so the route has no per-kg rate.
  await db.query("insert into routes (code, name, divisor, rate_per_kg_vnd, rate_is_sample, kind) values ('INTL-ELLIE', 'Quốc tế', 6000, 0, false, 'international') on conflict (code) do nothing");
  const password = env.SEED_DEMO_PASSWORD;
  if (!password) return;
  for (const [code, name] of DEMO_AGENCIES) {
    await db.query("insert into agencies (code, name) values ($1,$2) on conflict (code) do nothing", [code, name]);
  }
  const hash = await hashPassword(password);
  for (const u of DEMO_USERS) {
    const exists = await db.query("select 1 from staff_users where email = $1", [u.email]);
    if (exists.rows.length) continue;
    const agency = u.agency ? (await db.query<{ id: number }>("select id from agencies where code = $1", [u.agency])).rows[0].id : null;
    await db.query("insert into staff_users (email, name, role, password_hash, agency_id) values ($1,$2,$3,$4,$5)", [u.email, u.name, u.role, hash, agency]);
  }
}
