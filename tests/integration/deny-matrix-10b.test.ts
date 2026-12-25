// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { openDatabase, type Db } from "@/server/db";
import { RLS_TABLES } from "@/server/c/schema-rls-10b";

// Unit 10b, test-plan T4: every exported server action and every API route, called as every role against
// agency 02's objects. Oracle, for each non-owner role and each call:
//   1. a call that targets an agency-02 object (or is owner-only) is refused (ok:false, redirect, or 4xx);
//   2. a call that succeeds anyway returns no agency-02 marker;
//   3. after all calls, no agency-02 row changed (fingerprint of every covered table + accounts + rates).
// Identity comes from cookies only (next/headers is replaced by a cookie jar), exactly as in the app.

const jar = new Map<string, string>();
const hdrs = new Headers({ "user-agent": "vitest", "x-forwarded-for": "203.0.113.7" });
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string | { name: string }, value?: string) => { if (typeof name === "string") jar.set(name, String(value)); },
    delete: (name: string | { name: string }) => { jar.delete(typeof name === "string" ? name : name.name); },
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  }),
  headers: async () => hdrs,
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw Object.assign(new Error(`NEXT_REDIRECT ${to}`), { digest: `NEXT_REDIRECT;${to}` }); },
  notFound: () => { throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" }); },
}));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), connection: async () => undefined, after: () => undefined }));

process.env.SESSION_SECRET = "deny-matrix-test-session-secret-0123456789";
const SECRET = "KRSXG5CTMVRXEZLUMUZDAMRWGE2DAMBQ";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

let db: Db;
const id: Record<string, number> = {};
const O1 = "DM01-ORDR-X";
const O2 = "RLS2-ORDR-X";
const TOKEN1 = "t1-" + randomBytes(16).toString("hex");
const TOKEN2 = "t2-" + randomBytes(16).toString("hex");
const MARKERS = ["RLS2", "Người Gửi ĐL02", "0977000222"];
let H2 = 0, I2 = 0, LEGACY = "";

type Role = "owner" | "manager02" | "manager01" | "staff01" | "driver01" | "partner" | "anonymous" | "customer";
const ROLES: Role[] = ["manager01", "staff01", "driver01", "partner", "anonymous", "customer"];
const LOGIN: Partial<Record<Role, string>> = { owner: "owner", manager02: "ql02", manager01: "ql01", staff01: "kho01", driver01: "tx01", partner: "doitac" };

beforeAll(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: "demo-test-password-123", SEED_TOTP_SECRET: SECRET });
  (globalThis as unknown as { __pfDb?: Promise<Db> }).__pfDb = Promise.resolve(db);
  const q = (sql: string, p: unknown[] = []) => db.query(sql, p);
  // A second partner owns agency 02's trip, so the partner under test has nothing on it.
  await q("insert into staff_users (email, name, role, password_hash) select 'doitac2@demo.test', 'Đối tác 2', 'partner', password_hash from staff_users where email = 'doitac@demo.test'");
  const ids = async (sql: string) => (await db.query<{ k: string; id: number }>(sql)).rows.forEach((r) => (id[r.k] = Number(r.id)));
  await ids("select code as k, id from agencies");
  await ids("select split_part(email, '@', 1) as k, id from staff_users");
  await ids("select code as k, id from routes");
  const [a1, a2, r] = [id["01"], id["02"], id["HN-HCM"]];
  for (const [code, agency, mgr, token, phone, name] of [[O1, a1, id.ql01, TOKEN1, "0911000111", "Khách ĐL01"], [O2, a2, id.ql02, TOKEN2, "0977000222", "Người Gửi ĐL02"]] as const) {
    await q(`insert into c_orders (code, origin_agency_id, agency_id, route_id, link_token_hash, link_expires_at, pickup_code, sender_name, sender_phone, sender_phone_norm, receiver_phone, created_by, status, declared_at, declared_parcels, quote_fee_vnd, quoted_at)
             values ($1, $2, $2, $3, $4, now() + interval '7 days', '1234', $6, $7, $7, '0900000000', $5, 'declared', now(), 1, 100000, now())`, [code, agency, r, sha(token), mgr, name, phone]);
    await q("insert into c_parcels (code, order_code, seq) values ($1 || '-P1', $1, 1)", [code]);
    await q("insert into c_custody (subject, holder_kind) values ('parcel:' || $1 || '-P1', 'customer')", [code]);
  }
  await q("insert into c_trips (code, route_id, driver_id, partner_id, created_by) values ('T-RLS2', $1, $2, $3, $4)", [r, id.tx02, id.doitac2, id.owner]);
  await q("insert into c_master_bags (code, ext_code, agency_id, route_id, created_by) values ('G-RLS2', 'GX-RLS2', $1, $2, $3)", [a2, r, id.kho02]);
  await q("insert into c_boxes (code, ext_code, agency_id, route_id, created_by) values ('B-RLS2', 'BX-RLS2', $1, $2, $3)", [a2, r, id.kho02]);
  await q("insert into c_box_items (box_code, order_code, parcels) values ('B-RLS2', $1, 1)", [O2]);
  H2 = (await db.query<{ id: number }>("insert into c_handovers (kind, agency_id, trip_code, from_user_id, to_user_id, created_by) values ('agency_trip', $1, 'T-RLS2', $2, $3, $2) returning id", [a2, id.kho02, id.tx02])).rows[0].id;
  await q("insert into c_handover_items (handover_id, subject) values ($1, 'box:B-RLS2')", [H2]);
  await q("insert into c_media (id, owner, purpose, kind, file_name, mime, size_bytes, uploaded_by) values ('00000000-0000-4000-8000-0000000002a2', $1, 'declare', 'photo', 'a.jpg', 'image/jpeg', 1, $2)", [`order:${O2}`, id.kho02]);
  I2 = (await db.query<{ id: number }>("insert into c_incidents (subject, agency_id, type, note, reported_by) values ('box:B-RLS2', $1, 'damaged', 'x', $2) returning id", [a2, id.kho02])).rows[0].id;
  await q("insert into c_notifications (agency_id, kind, message) values ($1, 'test', 'agency 02')", [a2]);
  await q("insert into c_ledger_agency (agency_id, kind, amount_vnd, recorded_by) values ($1, 'payment', 1000, $2)", [a2, id.ql02]);
  await q("insert into c_ledger_customer (order_code, agency_id, amount_vnd, method, recorded_by) values ($1, $2, 1000, 'cash', $3)", [O2, a2, id.ql02]);
  await q("insert into c_ledger_cod (order_code, stage, amount_vnd, recorded_by) values ($1, 'collected', 1000, $2)", [O2, id.tx02]);
  await q("insert into c_pii_pending (order_code, changes, reason, requested_by) values ($1, '[]', 'r', $2)", [O2, id.ql02]);
  await q("insert into c_agency_rates (agency_id, route_id, rate_per_kg_vnd, min_fee_vnd) values ($1, $2, 5000, 0)", [a2, r]);
  const cat = (await db.query<{ id: number }>("select id from categories limit 1")).rows[0].id;
  const { createOrder } = await import("@/server/orders");
  LEGACY = (await createOrder(db, {
    countryCode: "US", parcels: [{ kg: 1, l: 10, w: 10, h: 10 }], items: [{ name: "Áo", categoryId: cat, qty: 1, declaredValueVnd: 1000 }],
    sender: { name: "Người Gửi ĐL02", phone: "0977000222", email: "a@example.com", address: "RLS2 street" }, recipient: { name: "B", phone: "+1 212 555 0100", email: "b@example.com", address: "y", postal: "1" }, acceptedTerms: true,
  })).code;
}, 60_000);

afterAll(() => db?.close());

// Signs in as `role` by cookie: a real session row (with a fresh step-up, so the refusal is about the object).
async function become(role: Role) {
  jar.clear();
  // One client address per role, so one role's wrong links do not lock the next role out of the link gate.
  hdrs.set("x-forwarded-for", `203.0.113.${[...ROLES, "owner", "manager02"].indexOf(role) + 10}`);
  const who = LOGIN[role];
  if (who) {
    const token = randomBytes(24).toString("hex");
    await db.query("insert into sessions (token_hash, user_id, expires_at, stepup_at) values ($1, $2, now() + interval '1 hour', now())", [sha(token), id[who]]);
    jar.set("pf_session", token);
  }
  if (role === "customer") {
    const { customerToken } = await import("@/server/auth");
    jar.set("pf_track", customerToken(O1));
  }
}

// Agency-02 rows of every covered table, the accounts and the agency rates (audit rows are written by refusals).
async function fingerprint(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of [...RLS_TABLES.filter((x) => x !== "audit_log"), "staff_users", "c_agency_rates"]) {
    const { rows } = await db.query<{ h: string | null }>(
      `select md5(string_agg(t::text, '|' order by t::text)) as h from ${t} t where t::text like '%RLS2%' or to_jsonb(t)->>'agency_id' = $1 or t::text like $2`,
      [String(id["02"]), `%${LEGACY}%`],
    );
    out[t] = rows[0].h ?? "";
  }
  return out;
}

type Call = unknown[] | ((role: Role) => unknown[]);
const tok = (role: Role) => (role === "customer" ? TOKEN1 : role === "owner" ? TOKEN2 : "bogus-token-000000");
const sealArgs = ["SEAL-1", "00000000-0000-4000-8000-0000000002a2"];
// Args per action, aimed at agency 02. SELF: acts on the caller's own account / own agency / own link (allowed, but
// still checked by the oracle: no marker in the reply, no agency-02 row changed).
const ACTIONS: Record<string, { args: Call; self?: true }> = {
  // c.ts
  cCreateDraft: { args: () => [{ senderPhone: "0912000000", senderName: "X", routeId: id["HN-HCM"], agencyId: id["02"] }], self: true },
  // Public by design (12/12/2026): anyone may start a draft in any active agency. Aimed at agency 01 here, so the
  // agency-02 fingerprint still proves that nothing else writes there.
  cCreateRequest: { args: () => [{ senderPhone: "0912000001", senderName: "X", agencyId: id["01"], dest: { kind: "domestic", province: "TP. Hồ Chí Minh" } }], self: true },
  // Owner decision 13/12/2026: only the signed-in Google account that owns the order may reopen it.
  cOpenMyOrder: { args: [O2] },
  cRegenerateLink: { args: [O2] },
  cDeclare: { args: (r) => [tok(r), {}], self: true },
  cConfirmQuote: { args: (r) => [tok(r), { termsAccepted: true, feeVnd: 100000 }], self: true },
  cVerifyLinkDevice: { args: (r) => [tok(r), "0900000000"], self: true },
  // Customer Google sign-in (owner decision 12/12/2026): sign-out is the caller's own; unbinding is owner-only.
  cCustomerLogout: { args: [], self: true },
  cUnbindOrderAccount: { args: [O2] },
  cQuoteOrder: { args: [O2, { feeVnd: 1000 }] },
  cStartCheck: { args: [O2] },
  cSubmitCheck: { args: [O2, { parcels: 1, items: 1, weightKg: 1 }] },
  cResolveBlock: { args: [O2, { mode: "approve", reason: "lý do đủ dài" }] },
  cEditOrder: { args: [O2, 1, { receiver_name: "X" }, "lý do đủ dài"] },
  cDecidePiiChange: { args: [O2, true] },
  cCancelOrder: { args: [O2, "lý do đủ dài"] },
  cTransferOrderAgency: { args: () => [O2, id["01"], "lý do đủ dài"] },
  cClaimOrderPic: { args: [O2] },
  cCustomerPayment: { args: [O2, { amountVnd: 1000, method: "cash", note: "" }] },
  cPickup: { args: [O2, "1234", [`${O2}-P1`]] },
  cCreateHandover: { args: [{ kind: "agency_trip", subjects: ["box:B-RLS2"], tripCode: "T-RLS2" }] },
  cReceiveItem: { args: () => [H2, "B-RLS2"] },
  cConfirmHandover: { args: () => [H2, true] },
  cCancelHandover: { args: () => [H2] },
  cCreateBox: { args: () => [id["HN-HCM"]], self: true },
  cSuggestBoxes: { args: () => [id["HN-HCM"]], self: true },
  cAddToBox: { args: ["B-RLS2", O2, 1] },
  cRemoveFromBox: { args: ["B-RLS2", O2] },
  cMeasureBox: { args: ["B-RLS2", { kg: 1, l: 10, w: 10, h: 10 }] },
  cSealBox: { args: ["B-RLS2", ...sealArgs] },
  cReleaseHeldBox: { args: ["B-RLS2", "lý do đủ dài"] },
  cCreateMasterBag: { args: () => [id["HN-HCM"]], self: true },
  cAddBoxToMasterBag: { args: ["G-RLS2", "B-RLS2"] },
  cRemoveBoxFromMasterBag: { args: ["G-RLS2", "B-RLS2"] },
  cSealMasterBag: { args: ["G-RLS2", ...sealArgs] },
  cReportIncident: { args: [{ subject: "box:B-RLS2", type: "damaged", note: "x", mediaId: sealArgs[1] }] },
  cCloseIncident: { args: () => [I2, "đã xử lý xong"] },
  cHandToEllie: { args: ["T-RLS2", { mediaId: sealArgs[1], trackings: { [O2]: "TRK1" } }] },
  cCreateTrip: { args: () => [{ routeId: id["HN-HCM"], driverId: id.tx02, partnerId: id.doitac2 }] },
  cCloseTrip: { args: ["T-RLS2"] },
  cDeliver: { args: [O2, 0, "x"] },
  cRefuse: { args: [O2, "x", sealArgs[1]] },
  cRecordCod: { args: [O2, "remitted_to_owner", 1000, "x"] },
  cAgencyEntry: { args: () => [{ agencyId: id["02"], kind: "payment", amountVnd: 1000, note: "x" }] },
  cScan: { args: [O2] },
  cMarkRead: { args: [], self: true },
  // cAdmin.ts
  cCreateAgency: { args: ["09", "Đại lý 09"] },
  // A manager creates staff of its OWN agency (roles table); agencyId 02 must be ignored or refused.
  cCreateAccount: { args: () => [{ email: "new02@demo.test", name: "X", role: "staff", agencyId: id["02"], password: "mat-khau-dai-123456" }], self: true },
  cCreateRoute: { args: [{ code: "R-X", name: "X", ratePerKgVnd: 1, divisor: 5000 }] },
  cUpdateRoute: { args: () => [id["HN-HCM"], { name: "X", ratePerKgVnd: 1, divisor: 5000 }] },
  cSaveSettings: { args: [{ c_link_days: "3" }] },
  cAssignOrder: { args: () => [O2, id.kho02] },
  cSetRouteActive: { args: () => [id["HN-HCM"], false] },
  cChangeOwnPassword: { args: ["wrong-password", "mat-khau-moi-123456"], self: true },
  cResetPassword: { args: () => [id.kho02, "mat-khau-moi-123456"] },
  cSetAccountActive: { args: () => [id.kho02, false] },
  cSaveAgencyRate: { args: () => [{ routeId: id["HN-HCM"], ratePerKgVnd: 1, agencyId: id["02"] }], self: true },
  // cPrivacy.ts (agency 02's customer phone)
  cPrivacyFind: { args: ["0977000222"] },
  cPrivacyExport: { args: ["0977000222"] },
  cPrivacyErase: { args: ["0977000222"] },
  // twostep.ts
  cStartTotp: { args: [], self: true },
  cConfirmTotp: { args: ["000000"], self: true },
  cDisableTotp: { args: ["000000"], self: true },
  cResetTotp: { args: () => [id.ql02] },
  cStepUp: { args: ["000000"], self: true },
  cRevokeOtherSessions: { args: [], self: true },
  // push.ts
  cPushSubscribe: { args: [{ endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "a", auth: "b" } }], self: true },
  cPushUnsubscribe: { args: ["https://push.example/rls2"], self: true },
  cPushStatus: { args: ["https://push.example/rls2"], self: true },
  // auth.ts
  loginAction: { args: ["ql02@demo.test", "wrong-password"] },
  logoutAction: { args: [], self: true },
  // customer.ts (legacy public flow + tracking lookup)
  createOrderAction: { args: [{}] },
  lookupAction: { args: [O2, "0900000000"] },
  confirmQuoteAction: { args: [O2] },
  rejectQuoteAction: { args: [O2, "x"] },
  // admin.ts (legacy owner screens)
  paymentAction: { args: () => [LEGACY, { amountVnd: 1000, method: "cash", reference: "", kind: "payment", reason: "" }] },
  closeIncidentAction: { args: () => [LEGACY, 1, "x"] },
  reopenIncidentAction: { args: () => [LEGACY, 1, "x"] },
  cancelAction: { args: () => [LEGACY, "lý do đủ dài"] },
  completeAction: { args: () => [LEGACY] },
  reopenAction: { args: () => [LEGACY, "lý do đủ dài"] },
  verifyConfirmationAction: { args: () => [LEGACY] },
  deleteMediaAction: { args: ["x", "lý do đủ dài"] },
  saveCountryAction: { args: [{ code: "US", nameVi: "X", nameEn: "X", active: false, minPriceVnd: 1 }] },
  saveTiersAction: { args: ["US", [{ fromHalfKg: 1, toHalfKg: null, perKgVnd: 1 }]] },
  saveSettingsAction: { args: [{ session_hours: "1" }] },
  saveCategoryAction: { args: [{ nameVi: "X", nameEn: "X", active: true }] },
  // warehouse.ts (legacy warehouse)
  receiveAction: { args: () => [LEGACY, 1, 1, ""] },
  startInspectionAction: { args: () => [LEGACY, 1] },
  itemResultAction: { args: () => [LEGACY, 1, 1, "ok", null, ""] },
  extraItemAction: { args: () => [LEGACY, 1, "x", 1] },
  measurementsAction: { args: () => [LEGACY, 1, []] },
  finalizeAction: { args: () => [LEGACY, 1] },
  shipmentAction: { args: () => [LEGACY, 1, "x", "y"] },
  dispatchAction: { args: () => [LEGACY, 1] },
  findOrderAction: { args: () => [LEGACY] },
  packTargetAction: { args: () => [LEGACY] },
  openIncidentAction: { args: () => [LEGACY, "other", "x"] },
};
// Global settings only the owner changes (architecture roles table): refused for every other role even though
// no agency-02 row is involved.
const OWNER_ONLY = ["cCreateAgency", "cCreateRoute", "cUpdateRoute", "cSaveSettings", "cSetRouteActive", "cCreateTrip", "saveCountryAction", "saveTiersAction", "saveSettingsAction", "saveCategoryAction"];

const MODULES = ["c", "cAdmin", "cPrivacy", "twostep", "push", "auth", "customer", "admin", "warehouse"] as const;
async function allActions(): Promise<Record<string, (...a: unknown[]) => Promise<unknown>>> {
  const out: Record<string, (...a: unknown[]) => Promise<unknown>> = {};
  for (const m of MODULES) {
    const mod = (await import(`@/app/actions/${m}.ts`)) as Record<string, unknown>;
    for (const [k, v] of Object.entries(mod)) if (typeof v === "function") out[k] = v as (...a: unknown[]) => Promise<unknown>;
  }
  return out;
}

type Outcome = { ok: boolean; body: string };
async function callAction(fn: (...a: unknown[]) => Promise<unknown>, args: unknown[]): Promise<Outcome> {
  try {
    const r = (await fn(...args)) as { ok?: boolean } | undefined;
    return { ok: r?.ok === true, body: JSON.stringify(r ?? null) };
  } catch (err) {
    return { ok: false, body: String((err as Error).message) }; // redirect to sign-in, or a hard refusal
  }
}

const leaks = (body: string) => MARKERS.filter((m) => body.includes(m));

describe("deny matrix (T4): server actions", () => {
  test("every exported action has an entry", async () => {
    const names = Object.keys(await allActions()).filter((n) => n !== "safe");
    expect(names.filter((n) => !ACTIONS[n])).toEqual([]);
    expect(names.length).toBeGreaterThan(90);
  });

  test("every non-owner role is refused on agency 02's objects; nothing of agency 02 leaks or changes", async () => {
    const actions = await allActions();
    const before = await fingerprint();
    const wrong: string[] = [];
    for (const role of ROLES) {
      for (const [name, spec] of Object.entries(ACTIONS)) {
        if (name === "logoutAction") continue; // run last: it ends the session
        await become(role);
        const args = typeof spec.args === "function" ? spec.args(role) : spec.args;
        const r = await callAction(actions[name], args);
        if (r.ok && (!spec.self || OWNER_ONLY.includes(name))) wrong.push(`${role} ${name}: allowed`);
        if (r.ok && leaks(r.body).length) wrong.push(`${role} ${name}: leaked ${leaks(r.body).join(",")}`);
      }
      await become(role);
      await callAction(actions.logoutAction, []);
    }
    expect(wrong).toEqual([]);
    const after = await fingerprint();
    expect(Object.keys(before).filter((t) => before[t] !== after[t])).toEqual([]);
  }, 240_000);

  test("the owner and agency 02's manager reach the same objects (the refusals above are about the role, not bad arguments)", async () => {
    const actions = await allActions();
    for (const role of ["manager02", "owner"] as Role[]) {
      await become(role);
      for (const name of role === "owner" ? ["cQuoteOrder", "cCustomerPayment", "cRegenerateLink"] : ["cQuoteOrder", "cAssignOrder", "cCustomerPayment"]) {
        const spec = ACTIONS[name];
        const r = await callAction(actions[name], typeof spec.args === "function" ? spec.args(role) : spec.args);
        expect(r.ok, `${role} ${name} ${r.body}`).toBe(true);
      }
    }
    const found = await callAction(actions.cPrivacyFind, ["0977000222"]);
    expect(found.ok && leaks(found.body).length > 0).toBe(true);
  });
});

// API routes: (role) => Request, aimed at agency 02. 2xx is allowed only where the route is meant for the role and
// carries nothing of agency 02.
const BASE = "http://localhost:3000";
const req = (path: string, init: { method?: string; headers?: Record<string, string>; body?: BodyInit } = {}) => new NextRequest(`${BASE}${path}`, init as ConstructorParameters<typeof NextRequest>[1]);
const ROUTES: { name: string; mod: string; method: string; make: () => NextRequest; params?: Record<string, string>; openTo?: Role[] }[] = [
  { name: "c-media upload", mod: "api/c-media/route", method: "POST", make: () => req(`/api/c-media?owner=order:${O2}&purpose=other`, { method: "POST", headers: { "content-type": "image/jpeg" }, body: "x" }) },
  { name: "c-media view", mod: "api/c-media/[id]/route", method: "GET", make: () => req("/api/c-media/00000000-0000-4000-8000-0000000002a2"), params: { id: "00000000-0000-4000-8000-0000000002a2" } },
  { name: "c-media purge", mod: "api/c-media/purge/route", method: "POST", make: () => req("/api/c-media/purge", { method: "POST" }) },
  { name: "c-backup", mod: "api/c-backup/route", method: "POST", make: () => req("/api/c-backup", { method: "POST" }) },
  { name: "c-sla GET", mod: "api/c-sla/route", method: "GET", make: () => req("/api/c-sla") },
  { name: "c-sla POST", mod: "api/c-sla/route", method: "POST", make: () => req("/api/c-sla", { method: "POST" }) },
  // Managers export their own agency (allowed): the reply must not contain agency 02.
  { name: "c-report", mod: "api/c-report/route", method: "GET", make: () => req("/api/c-report?from=2000-01-01&to=2100-01-01&format=csv"), openTo: ["manager01"] },
  { name: "c-report statement 02", mod: "api/c-report/route", method: "GET", make: () => req(`/api/c-report?from=2000-01-01&to=2100-01-01&format=statement&agency=${id["02"]}`) },
  { name: "c-report order pdf", mod: "api/c-report/order/[code]/route", method: "GET", make: () => req(`/api/c-report/order/${O2}`), params: { code: O2 } },
  { name: "legacy media upload", mod: "api/media/route", method: "POST", make: () => req(`/api/media?order=${LEGACY}`, { method: "POST", headers: { "content-type": "image/jpeg" }, body: "x" }) },
  { name: "legacy media view", mod: "api/media/[id]/route", method: "GET", make: () => req("/api/media/lm-x"), params: { id: "lm-x" } },
  // Customer Google sign-in: no role reaches anything; without a Google client it answers 503, a forged callback goes to a sign-in error.
  { name: "google start", mod: "api/auth/google/start/route", method: "GET", make: () => req(`/api/auth/google/start?next=/k/${O2}`) },
  { name: "google callback", mod: "api/auth/google/callback/route", method: "GET", make: () => req("/api/auth/google/callback?code=x&state=y") },
  { name: "health", mod: "api/health/route", method: "GET", make: () => req("/api/health"), openTo: ROLES },
  { name: "ops search", mod: "ops/search/route", method: "POST", make: () => req("/ops/search", { method: "POST", body: (() => { const f = new FormData(); f.set("q", O2); return f; })() }) },
];

describe("deny matrix (T4): API routes", () => {
  test("every API route file is listed", async () => {
    const { globSync } = await import("node:fs");
    const files = globSync("src/app/**/route.ts").map((f) => f.replace(/\\/g, "/").replace(/^src\/app\//, "").replace(/\.ts$/, ""));
    expect(files.filter((f) => !ROUTES.some((r) => r.mod === f) && !f.startsWith("(public)") && !f.startsWith("print"))).toEqual([]);
  });

  test("every non-owner role is refused or gets nothing of agency 02", async () => {
    const wrong: string[] = [];
    for (const role of ROLES) {
      for (const r of ROUTES) {
        await become(role);
        const mod = (await import(`@/app/${r.mod}.ts`)) as Record<string, (req: NextRequest, ctx?: unknown) => Promise<Response>>;
        const res = await mod[r.method](r.make(), { params: Promise.resolve(r.params ?? {}) });
        const body = await res.text().catch(() => "");
        const location = res.headers.get("location") ?? "";
        const passed = res.status < 300 || (res.status < 400 && !/login|stepup/.test(location) && location.includes(O2));
        if (passed && !r.openTo?.includes(role)) wrong.push(`${role} ${r.name}: ${res.status} ${location}`);
        if (leaks(body + location).length) wrong.push(`${role} ${r.name}: leaked`);
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);
});
