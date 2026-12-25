import { normalizeVnPhone } from "@/lib/phone";
import { ServiceError, type Actor } from "../audit";
import { type Db, type Queryable, asActor } from "../db";
import { MAX_VND, agencyScope, clean, iso, n, randomCode, run, staff, vndText } from "./core";

// Spec 5.2: Global Customer Identity keyed by normalized phone.
// Returning customers sending from a different agency automatically get their name & pickup address
// prefilled on their /k/[token] link ONLY when their browser proves ownership via a signed,
// version-bound HttpOnly pf_cust cookie — eliminating cross-agency PII harvesting & profile poisoning!

function isUniqueViolation(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { code?: string }).code === "23505");
}

function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, (m) => `\\${m}`);
}

async function insertCustomerRow(
  q: Queryable,
  phoneNorm: string,
  phoneDisplay: string,
  fullName: string | null,
  defaultAddress: string | null,
): Promise<{ id: number; code: string; version: number }> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = `KH-${randomCode(6)}`;
    try {
      const row = (await q.query<{ id: number; code: string; profile_version: number }>(
        `insert into c_customers (code, phone_norm, phone_display, full_name, default_address)
         values ($1, $2, $3, $4, $5)
         on conflict (phone_norm) do update set phone_norm = excluded.phone_norm
         returning id, code, profile_version`,
        [code, phoneNorm, phoneDisplay, fullName, defaultAddress],
      )).rows[0];
      return { id: n(row.id), code: row.code, version: n(row.profile_version) };
    } catch (err) {
      if (isUniqueViolation(err) && attempt < 7) continue;
      throw err;
    }
  }
  throw new ServiceError("Không tạo được mã khách hàng, thử lại.");
}

// Insert-only lookup/registration used by staff createDraft: NEVER overwrites an existing customer's
// name or address (prevents cross-agency profile poisoning).
export async function ensureCustomerProfile(
  q: Queryable,
  phone: string,
): Promise<{ id: number; code: string; version: number }> {
  const norm = normalizeVnPhone(phone);
  const display = clean(phone, 30);
  const existing = (await q.query<{ id: number; code: string; profile_version: number }>(
    "select id, code, profile_version from c_customers where phone_norm = $1",
    [norm],
  )).rows[0];
  if (existing) return { id: n(existing.id), code: existing.code, version: n(existing.profile_version) };
  return insertCustomerRow(q, norm, display, null, null);
}

export type VerifiedCustomerCookie = { id: number; version: number } | null | undefined;

// Customer declaration profile sync (Spec 5.2 + EGM Blocker #1 defense):
//  - NEVER modifies c_customers or mints pf_cust when submitted from a logged-in staff device.
//  - NEVER overwrites an already-claimed customer profile (full_name != null) or mints pf_cust
//    unless the browser already holds the valid version-bound pf_cust cookie for this customer.
//  - Result: rogue Agency B staff cannot poison Agency A's customer or mint a forged pf_cust cookie
//    by creating a draft + declaring for a victim's phone!
export async function upsertCustomerProfile(
  q: Queryable,
  input: {
    phone: string;
    fullName?: string | null;
    defaultAddress?: string | null;
    isStaffDevice?: boolean;
    verifiedProfile?: VerifiedCustomerCookie;
  },
): Promise<{ id: number; code: string; version: number; canSetProfileCookie: boolean }> {
  const norm = normalizeVnPhone(input.phone);
  const display = clean(input.phone, 30);
  const name = clean(input.fullName ?? "", 120) || null;
  const addr = clean(input.defaultAddress ?? "", 500) || null;
  const isStaff = Boolean(input.isStaffDevice);

  let existing = (await q.query<{ id: number; code: string; full_name: string | null; profile_version: number }>(
    "select id, code, full_name, profile_version from c_customers where phone_norm = $1 for update",
    [norm],
  )).rows[0];

  if (!existing) {
    const created = await insertCustomerRow(
      q,
      norm,
      display,
      isStaff ? null : name,
      isStaff ? null : addr,
    );
    existing = (await q.query<{ id: number; code: string; full_name: string | null; profile_version: number }>(
      "select id, code, full_name, profile_version from c_customers where id = $1 for update",
      [created.id],
    )).rows[0];
    const freshlyClaimed = !isStaff && Boolean(name || addr);
    return {
      id: n(existing.id),
      code: existing.code,
      version: n(existing.profile_version),
      canSetProfileCookie: freshlyClaimed,
    };
  }

  const id = n(existing.id);
  const version = n(existing.profile_version);
  const alreadyClaimed = Boolean(existing.full_name && existing.full_name.trim());
  const holdsValidCookie = Boolean(
    input.verifiedProfile &&
    input.verifiedProfile.id === id &&
    input.verifiedProfile.version === version,
  );
  const allowMutation = !isStaff && (!alreadyClaimed || holdsValidCookie);

  if (allowMutation && (name || addr)) {
    await q.query(
      `update c_customers set
         phone_display = $2,
         full_name = coalesce($3, full_name),
         default_address = coalesce($4, default_address),
         updated_at = now()
       where id = $1`,
      [id, display, name, addr],
    );
  }
  return {
    id,
    code: existing.code,
    version,
    canSetProfileCookie: allowMutation,
  };
}

export async function customerProfileByPhone(
  q: Queryable,
  phoneNorm: string,
): Promise<{ id: number; code: string; version: number; fullName: string | null; defaultAddress: string | null } | null> {
  const r = (await q.query<{ id: number; code: string; profile_version: number; full_name: string | null; default_address: string | null }>(
    "select id, code, profile_version, full_name, default_address from c_customers where phone_norm = $1 and phone_norm not like 'erased:%'",
    [phoneNorm],
  )).rows[0];
  return r
    ? { id: n(r.id), code: r.code, version: n(r.profile_version), fullName: r.full_name, defaultAddress: r.default_address }
    : null;
}

// Owner-only global customer directory (paginates matching customers BEFORE counting orders).
export async function listGlobalCustomers(q: Queryable, actor: Actor, search = "") {
  q = asActor(q, actor);
  staff(actor, ["admin"]);
  const s = clean(search, 80);
  const args: unknown[] = [];
  const conds: string[] = ["c.phone_norm not like 'erased:%'"];
  if (s) {
    const like = `%${escapeLike(s.toLowerCase())}%`;
    const normPhone = normalizeVnPhone(s);
    args.push(like);
    const p1 = `$${args.length}`;
    if (normPhone && normPhone.length >= 4) {
      args.push(`%${escapeLike(normPhone)}%`);
      const p2 = `$${args.length}`;
      conds.push(`(lower(c.code) like ${p1} escape '\\' or lower(coalesce(c.full_name,'')) like ${p1} escape '\\' or c.phone_norm like ${p2} escape '\\')`);
    } else {
      conds.push(`(lower(c.code) like ${p1} escape '\\' or lower(coalesce(c.full_name,'')) like ${p1} escape '\\')`);
    }
  }
  const { rows } = await q.query<Record<string, unknown>>(
    `with page as (
       select c.id, c.code, c.phone_display, c.full_name, c.default_address, c.updated_at
       from c_customers c
       where ${conds.join(" and ")}
       order by c.updated_at desc
       limit 300
     )
     select p.*,
       coalesce(s.orders_count, 0)::int as orders_count,
       coalesce(s.agencies_count, 0)::int as agencies_count
     from page p
     left join lateral (
       select count(o.code)::int as orders_count, count(distinct o.agency_id)::int as agencies_count
       from c_orders o
       where o.customer_id = p.id and o.erased_at is null
     ) s on true
     order by p.updated_at desc`,
    args,
  );
  return rows.map((r) => ({
    id: n(r.id),
    code: String(r.code),
    phone: String(r.phone_display),
    fullName: (r.full_name as string) ?? "",
    defaultAddress: (r.default_address as string) ?? "",
    ordersCount: n(r.orders_count),
    agenciesCount: n(r.agencies_count),
    updatedAt: iso(r.updated_at)!,
  }));
}

/* ------------------------------------------- Agency-Own Customer Pricing (Spec 5.1 Ledger 1) */

export async function listAgencyRates(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager", "staff"]);
  const scope = agencyScope(a);
  const targetAgency = scope ?? null;
  if (targetAgency === null) {
    const { rows } = await q.query<Record<string, unknown>>(
      `select ar.agency_id, ag.code as agency_code, ag.name as agency_name, r.id as route_id, r.code as route_code, r.name as route_name,
              ar.rate_per_kg_vnd, ar.min_fee_vnd, ar.updated_at
       from c_agency_rates ar
       join agencies ag on ag.id = ar.agency_id
       join routes r on r.id = ar.route_id
       order by ag.code, r.code`,
    );
    return rows.map((r) => ({
      agencyId: n(r.agency_id), agencyCode: String(r.agency_code), agencyName: String(r.agency_name),
      routeId: n(r.route_id), routeCode: String(r.route_code), routeName: String(r.route_name),
      ratePerKgVnd: n(r.rate_per_kg_vnd), minFeeVnd: n(r.min_fee_vnd), updatedAt: iso(r.updated_at),
    }));
  }
  const { rows } = await q.query<Record<string, unknown>>(
    `select $1::int as agency_id, r.id as route_id, r.code as route_code, r.name as route_name,
            coalesce(ar.rate_per_kg_vnd, 0)::int as rate_per_kg_vnd,
            coalesce(ar.min_fee_vnd, 0)::int as min_fee_vnd,
            ar.updated_at
     from routes r
     left join c_agency_rates ar on ar.route_id = r.id and ar.agency_id = $1
     where r.active
     order by r.code`,
    [targetAgency],
  );
  return rows.map((r) => ({
    agencyId: n(r.agency_id), agencyCode: "", agencyName: "",
    routeId: n(r.route_id), routeCode: String(r.route_code), routeName: String(r.route_name),
    ratePerKgVnd: n(r.rate_per_kg_vnd), minFeeVnd: n(r.min_fee_vnd), updatedAt: iso(r.updated_at),
  }));
}

export async function saveAgencyRate(
  db: Db,
  actor: Actor,
  input: { routeId: number; ratePerKgVnd: number; minFeeVnd?: number; agencyId?: number },
) {
  db = asActor(db, actor);
  const a = staff(actor, ["manager", "admin"]);
  const agencyId = a.role === "admin" ? Number(input.agencyId) : (a.agencyId as number);
  if (!Number.isInteger(agencyId) || agencyId <= 0) throw new ServiceError("Chọn đại lý hợp lệ.");
  const routeId = Number(input.routeId);
  if (!Number.isInteger(routeId) || routeId <= 0) throw new ServiceError("Tuyến không hợp lệ.");
  const rate = Number(input.ratePerKgVnd);
  const minFee = Number(input.minFeeVnd ?? 0);
  if (!Number.isInteger(rate) || rate < 0 || rate > MAX_VND) throw new ServiceError(`Đơn giá/kg từ 0 đến ${vndText(MAX_VND)}.`);
  if (!Number.isInteger(minFee) || minFee < 0 || minFee > MAX_VND) throw new ServiceError(`Phí tối thiểu từ 0 đến ${vndText(MAX_VND)}.`);
  return run(db, a, "c.agency_rate.saved", null, async (tx) => {
    const ag = await tx.query("select 1 from agencies where id = $1 and active", [agencyId]);
    if (!ag.rows.length) throw new ServiceError("Đại lý không hợp lệ.");
    const route = await tx.query("select 1 from routes where id = $1 and active", [routeId]);
    if (!route.rows.length) throw new ServiceError("Tuyến không hợp lệ.");
    await tx.query(
      `insert into c_agency_rates (agency_id, route_id, rate_per_kg_vnd, min_fee_vnd, updated_by, updated_at)
       values ($1, $2, $3, $4, $5, now())
       on conflict (agency_id, route_id) do update set
         rate_per_kg_vnd = excluded.rate_per_kg_vnd,
         min_fee_vnd = excluded.min_fee_vnd,
         updated_by = excluded.updated_by,
         updated_at = now()`,
      [agencyId, routeId, rate, minFee, a.id],
    );
    return { agencyId, routeId, ratePerKgVnd: rate, minFeeVnd: minFee };
  }, (r) => r);
}
