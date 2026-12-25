// Unit 10b: real row-level security as the second layer behind the service checks.
// The app runs every scoped statement as the non-owner role pf_app with transaction-local settings app.role,
// app.agency_id, app.user_id, app.order_code (src/server/db.ts withContext). Owner/superuser connections
// (migrations, seeding, scripts) bypass RLS as before. No setting = role 'none' = no rows of a covered table.

type Rule = { table: string; see: string; insert?: string };

// Visibility per covered table. Expressions on the table's own columns where possible, so a row the actor just
// wrote is visible to it (insert … returning, on conflict); lookups in other tables go through security
// definer functions (no recursion between policies).
const RULES: Rule[] = [
  { table: "c_orders", see: "pf_order_ok(code, agency_id, origin_agency_id)" },
  { table: "c_parcels", see: "pf_sees_order(order_code)" },
  { table: "c_box_items", see: "pf_sees_order(order_code) or pf_sees_box(box_code)" },
  { table: "c_boxes", see: "pf_box_ok(code, agency_id, trip_code, held_trip_code)" },
  { table: "c_master_bags", see: "pf_bag_ok(code, agency_id, trip_code)" },
  { table: "c_trips", see: "pf_all() or pf_uid() in (driver_id, partner_id) or (pf_role() in ('manager','staff','driver') and (status = 'loading' or pf_trip_has_agency(code)))" },
  { table: "c_handovers", see: "pf_handover_ok(agency_id, from_user_id, to_user_id, created_by, confirmed_by, order_code, trip_code)" },
  { table: "c_handover_items", see: "pf_sees_handover(handover_id) or pf_sees_subject(subject)" },
  { table: "c_custody", see: "pf_all() or holder_user_id = pf_uid() or pf_sees_subject(subject)" },
  { table: "c_custody_moves", see: "pf_all() or pf_uid() in (from_user_id, to_user_id) or pf_sees_subject(subject)" },
  { table: "c_media", see: "pf_all() or uploaded_by = pf_uid() or pf_sees_subject(owner)" },
  { table: "c_media_uploads", see: "pf_all() or pf_sees_subject(owner)" },
  { table: "c_incidents", see: "pf_all() or pf_in_agency(agency_id) or pf_uid() in (reported_by, holder_user_id) or pf_sees_subject(subject)" },
  { table: "c_notifications", see: "pf_all() or user_id = pf_uid() or (user_id is null and pf_in_agency(agency_id))" },
  { table: "c_ledger_agency", see: "pf_all() or (pf_role() in ('manager','staff') and agency_id = pf_agency())" },
  { table: "c_ledger_customer", see: "pf_all() or pf_in_agency(agency_id) or pf_sees_order(order_code)" },
  { table: "c_ledger_cod", see: "pf_sees_order(order_code)" },
  { table: "c_pii_history", see: "pf_sees_order(order_code)" },
  { table: "c_pii_pending", see: "pf_sees_order(order_code)" },
  { table: "c_link_devices", see: "pf_sees_order(order_code)" },
  // One row per phone across agencies by design: an agency creating an order for a known phone links the same row.
  { table: "c_customers", see: "pf_all() or pf_role() in ('customer', 'manager', 'staff')" },
  { table: "c_client_ops", see: "pf_all() or user_id = pf_uid()" },
  { table: "c_push_subscriptions", see: "pf_all() or user_id = pf_uid()" },
  // Login failures are audited before anyone is known: inserts from any context.
  { table: "audit_log", see: "pf_all() or actor_id = pf_uid() or (order_code is not null and pf_sees_order(order_code))", insert: "true" },
  // Legacy single-warehouse tables (retired by unit 01): owner, legacy staff without agency, the order's customer.
  { table: "orders", see: "pf_legacy_ok(code)" },
  { table: "items", see: "pf_legacy_ok(order_code)" },
  { table: "parcels", see: "pf_legacy_ok(order_code)" },
  { table: "media", see: "pf_legacy_ok(order_code)" },
  { table: "payments", see: "pf_legacy_ok(order_code)" },
  { table: "quotes", see: "pf_legacy_ok(order_code)" },
  { table: "incidents", see: "pf_legacy_ok(order_code)" },
  { table: "extra_items", see: "pf_legacy_ok(order_code)" },
];

export const RLS_TABLES = RULES.map((r) => r.table);

const FUNCTIONS = `
create or replace function pf_role() returns text language sql stable as $$ select coalesce(nullif(current_setting('app.role', true), ''), 'none') $$;
create or replace function pf_agency() returns int language sql stable as $$ select nullif(current_setting('app.agency_id', true), '')::int $$;
create or replace function pf_uid() returns int language sql stable as $$ select nullif(current_setting('app.user_id', true), '')::int $$;
create or replace function pf_code() returns text language sql stable as $$ select nullif(current_setting('app.order_code', true), '') $$;
create or replace function pf_all() returns boolean language sql stable as $$ select pf_role() in ('admin', 'system') $$;
create or replace function pf_in_agency(a int) returns boolean language sql stable as $$ select pf_role() in ('manager', 'staff', 'driver') and a = pf_agency() $$;

create or replace function pf_trip_mine(p text) returns boolean language sql stable security definer set search_path from current as $$
  select exists (select 1 from c_trips t where t.code = p and pf_uid() in (t.driver_id, t.partner_id)) $$;

create or replace function pf_trip_has_agency(p text) returns boolean language sql stable security definer set search_path from current as $$
  select exists (select 1 from c_boxes b where p in (b.trip_code, b.held_trip_code) and b.agency_id = pf_agency())
      or exists (select 1 from c_master_bags g where g.trip_code = p and g.agency_id = pf_agency())
      or exists (select 1 from c_handovers h where h.trip_code = p and h.agency_id = pf_agency()) $$;

-- Driver / partner / customer reach beyond their agency: what is on their trips, in their hands, on their handovers.
create or replace function pf_box_ext(p text, trip text, held_trip text) returns boolean language sql stable security definer set search_path from current as $$
  select case pf_role()
    when 'driver' then exists (select 1 from c_trips t where t.code in (trip, held_trip) and t.driver_id = pf_uid())
      or exists (select 1 from c_custody c where c.subject = 'box:' || p and c.holder_kind = 'user' and c.holder_user_id = pf_uid())
      or exists (select 1 from c_handover_items i join c_handovers h on h.id = i.handover_id where i.subject = 'box:' || p and pf_uid() in (h.from_user_id, h.to_user_id))
    when 'partner' then exists (select 1 from c_trips t where t.code in (trip, held_trip) and t.partner_id = pf_uid())
      or exists (select 1 from c_handover_items i join c_handovers h on h.id = i.handover_id where i.subject = 'box:' || p and pf_uid() in (h.from_user_id, h.to_user_id))
    when 'customer' then exists (select 1 from c_box_items i where i.box_code = p and i.order_code = pf_code())
    else false end $$;

create or replace function pf_bag_ext(p text, trip text) returns boolean language sql stable security definer set search_path from current as $$
  select case pf_role()
    when 'driver' then exists (select 1 from c_trips t where t.code = trip and t.driver_id = pf_uid())
      or exists (select 1 from c_custody c where c.subject = 'bag:' || p and c.holder_kind = 'user' and c.holder_user_id = pf_uid())
      or exists (select 1 from c_boxes b join c_handover_items i on i.subject = 'box:' || b.code join c_handovers h on h.id = i.handover_id where b.bag_code = p and pf_uid() in (h.from_user_id, h.to_user_id))
    when 'partner' then exists (select 1 from c_trips t where t.code = trip and t.partner_id = pf_uid())
    else false end $$;

create or replace function pf_order_ext(p text) returns boolean language sql stable security definer set search_path from current as $$
  select case pf_role()
    when 'driver' then exists (select 1 from c_parcels x join c_custody c on c.subject = 'parcel:' || x.code where x.order_code = p and c.holder_kind = 'user' and c.holder_user_id = pf_uid())
      or exists (select 1 from c_box_items i join c_boxes b on b.code = i.box_code join c_trips t on t.code in (b.trip_code, b.held_trip_code) where i.order_code = p and t.driver_id = pf_uid())
      or exists (select 1 from c_handovers h where h.order_code = p and pf_uid() in (h.from_user_id, h.to_user_id))
    when 'partner' then exists (select 1 from c_box_items i join c_boxes b on b.code = i.box_code join c_trips t on t.code in (b.trip_code, b.held_trip_code) where i.order_code = p and t.partner_id = pf_uid())
    else false end $$;

create or replace function pf_order_ok(code text, agency int, origin int) returns boolean language sql stable as $$
  select pf_all()
      or (pf_role() in ('manager', 'staff', 'driver') and pf_agency() in (agency, origin))
      or (pf_role() = 'customer' and code = pf_code())
      or (pf_role() in ('driver', 'partner') and pf_order_ext(code)) $$;

create or replace function pf_box_ok(code text, agency int, trip text, held_trip text) returns boolean language sql stable as $$
  select pf_all() or pf_in_agency(agency) or (pf_role() in ('driver', 'partner', 'customer') and pf_box_ext(code, trip, held_trip)) $$;

create or replace function pf_bag_ok(code text, agency int, trip text) returns boolean language sql stable as $$
  select pf_all() or pf_in_agency(agency) or (pf_role() in ('driver', 'partner') and pf_bag_ext(code, trip)) $$;

create or replace function pf_handover_ok(agency int, from_user int, to_user int, created int, confirmed int, order_code text, trip text) returns boolean language sql stable as $$
  select pf_all() or pf_in_agency(agency) or pf_uid() in (from_user, to_user, created, confirmed)
      or (pf_role() = 'customer' and order_code = pf_code())
      or (pf_role() in ('driver', 'partner') and trip is not null and pf_trip_mine(trip)) $$;

create or replace function pf_sees_order(p text) returns boolean language sql stable security definer set search_path from current as $$
  select pf_all() or exists (select 1 from c_orders o where o.code = p and pf_order_ok(o.code, o.agency_id, o.origin_agency_id)) $$;

create or replace function pf_sees_box(p text) returns boolean language sql stable security definer set search_path from current as $$
  select pf_all() or exists (select 1 from c_boxes b where b.code = p and pf_box_ok(b.code, b.agency_id, b.trip_code, b.held_trip_code)) $$;

create or replace function pf_sees_bag(p text) returns boolean language sql stable security definer set search_path from current as $$
  select pf_all() or exists (select 1 from c_master_bags g where g.code = p and pf_bag_ok(g.code, g.agency_id, g.trip_code)) $$;

create or replace function pf_sees_handover(p int) returns boolean language sql stable security definer set search_path from current as $$
  select pf_all() or exists (select 1 from c_handovers h where h.id = p and pf_handover_ok(h.agency_id, h.from_user_id, h.to_user_id, h.created_by, h.confirmed_by, h.order_code, h.trip_code)) $$;

-- Subjects: order:CODE, parcel:CODE-Pn, box:CODE, bag:CODE.
create or replace function pf_sees_subject(s text) returns boolean language sql stable security definer set search_path from current as $$
  select case split_part(s, ':', 1)
    when 'order' then pf_sees_order(substr(s, 7))
    when 'parcel' then pf_all() or coalesce(pf_sees_order((select x.order_code from c_parcels x where x.code = substr(s, 8))), false)
    when 'box' then pf_sees_box(substr(s, 5))
    when 'bag' then pf_sees_bag(substr(s, 5))
    else pf_all() end $$;

create or replace function pf_legacy_ok(p text) returns boolean language sql stable as $$
  select pf_all() or (pf_role() = 'staff' and pf_agency() is null) or (pf_role() = 'customer' and p = pf_code()) $$;
`;

function policies(r: Rule): string {
  const t = r.table;
  return `
alter table ${t} enable row level security;
drop policy if exists pf_select on ${t};
drop policy if exists pf_insert on ${t};
drop policy if exists pf_update on ${t};
drop policy if exists pf_delete on ${t};
create policy pf_select on ${t} for select to pf_app using (${r.see});
create policy pf_insert on ${t} for insert to pf_app with check (${r.insert ?? "pf_role() <> 'none'"});
create policy pf_update on ${t} for update to pf_app using (${r.see}) with check (pf_role() <> 'none');
create policy pf_delete on ${t} for delete to pf_app using (${r.see});`;
}

export const RLS_10B_SQL = `
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'pf_app') then create role pf_app nologin; end if;
end $$;
-- Lets the owner connection switch to pf_app per transaction (PGlite, staging). Superusers need no grant; an
-- owner without admin rights on a pre-created pf_app (VPS: the app logs in as pf_app) skips it.
do $$ begin
  execute 'grant pf_app to ' || quote_ident(current_user);
exception when others then null;
end $$;
do $$ begin
  execute format('grant usage on schema %I to pf_app', current_schema());
  execute format('grant select, insert, update, delete on all tables in schema %I to pf_app', current_schema());
  execute format('grant usage, select, update on all sequences in schema %I to pf_app', current_schema());
  execute format('alter default privileges in schema %I grant select, insert, update, delete on tables to pf_app', current_schema());
  execute format('alter default privileges in schema %I grant usage, select, update on sequences to pf_app', current_schema());
end $$;
${FUNCTIONS}
${RULES.map(policies).join("\n")}
-- config_version (unit 04) has RLS on with no policy: the cache version counter is shared, no data in it.
create policy pf_all_rows on config_version for all to pf_app using (true) with check (true);
`;

// Migration 027 (review 05/12/2026): writes, not only reads. 026 is applied as written; changes go here.
//  - c_agency_rates (one agency's price list) had no policy at all.
//  - Customer payments are written only for the writer's own agency (managers; the owner for any).
//  - An update to a box, master bag or incident must leave the row visible to the writer, so a bug that moves it
//    to another agency is refused. Inserts there stay open: a driver of one agency loads another agency's boxes
//    and a partner reports incidents for any agency.
const see = (t: string) => RULES.find((r) => r.table === t)!.see;
const RATES_WRITE = "pf_all() or (pf_role() = 'manager' and agency_id = pf_agency())";
export const RLS_027_SQL = `
create or replace function pf_code_agency() returns int language sql stable security definer set search_path from current as $$
  select agency_id from c_orders where code = pf_code() $$;
alter table c_agency_rates enable row level security;
drop policy if exists pf_select on c_agency_rates;
drop policy if exists pf_insert on c_agency_rates;
drop policy if exists pf_update on c_agency_rates;
drop policy if exists pf_delete on c_agency_rates;
create policy pf_select on c_agency_rates for select to pf_app
  using (pf_all() or pf_in_agency(agency_id) or (pf_role() = 'customer' and agency_id = pf_code_agency()));
create policy pf_insert on c_agency_rates for insert to pf_app with check (${RATES_WRITE});
create policy pf_update on c_agency_rates for update to pf_app using (${RATES_WRITE}) with check (${RATES_WRITE});
create policy pf_delete on c_agency_rates for delete to pf_app using (${RATES_WRITE});
drop policy if exists pf_insert on c_ledger_customer;
create policy pf_insert on c_ledger_customer for insert to pf_app with check (pf_all() or pf_in_agency(agency_id));
${["c_boxes", "c_master_bags", "c_incidents"].map((t) => `drop policy if exists pf_update on ${t};
create policy pf_update on ${t} for update to pf_app using (${see(t)}) with check (${see(t)});`).join("\n")}
`;

// Security review 2026-12-05. 1) `search_path from current` leaves pg_temp searched first, so a session that
// could run SQL might shadow a table inside these security definer functions with a temp table; pin it last.
// 2) Only managers (own agency) and the owner record customer payments (recordCustomerPayment, recordCod).
export const RLS_028_SQL = `
-- 3) The origin agency of an order never changes from the app (transfers move agency_id only). Without this a
-- manager could move both agency columns and hand an order wholly to another agency. Role 'none' = owner connection.
create or replace function pf_origin_fixed() returns trigger language plpgsql as $f$
begin
  if new.origin_agency_id is distinct from old.origin_agency_id and pf_role() <> 'none' then
    raise exception 'origin_agency_id cannot change' using errcode = '42501';
  end if;
  return new;
end $f$;
drop trigger if exists c_orders_origin_fixed on c_orders;
create trigger c_orders_origin_fixed before update of origin_agency_id on c_orders for each row execute function pf_origin_fixed();
-- 4) Transfer: the new row belongs to another agency, which the writer may not see (the receiving manager
-- transferring on, or back), and Postgres refuses an update whose new row the writer cannot read. The move goes
-- through this function, which re-checks the right itself: owner, or a manager of the order's CURRENT agency.
create or replace function pf_move_order(p text, to_agency int) returns void language plpgsql security definer as $f$
begin
  if not (pf_all() or exists (select 1 from c_orders where code = p and pf_role() = 'manager' and agency_id = pf_agency())) then
    raise exception 'transfer not allowed' using errcode = '42501';
  end if;
  -- The same guards as transferOrderAgency, so the function is no wider than the app.
  if not exists (select 1 from c_orders where code = p and status in ('draft', 'declared', 'received', 'checked') and agency_id <> to_agency)
     or exists (select 1 from c_box_items where order_code = p)
     or not exists (select 1 from agencies where id = to_agency and active) then
    raise exception 'transfer not allowed in this state' using errcode = '42501';
  end if;
  update c_orders set agency_id = to_agency, assigned_user_id = null, pic_user_id = null, version = version + 1, updated_at = now() where code = p;
end $f$;
revoke execute on function pf_move_order(text, int) from public;
grant execute on function pf_move_order(text, int) to pf_app;
-- 1) search_path: "from current" leaves pg_temp searched first, so a session able to run SQL could shadow a table
-- inside these security definer functions with a temp table; pin the schema, pg_temp last.
do $d$
declare s text := current_schema(); f text;
begin
  foreach f in array array['pf_trip_mine(text)', 'pf_trip_has_agency(text)', 'pf_box_ext(text, text, text)', 'pf_bag_ext(text, text)',
    'pf_order_ext(text)', 'pf_sees_order(text)', 'pf_sees_box(text)', 'pf_sees_bag(text)', 'pf_sees_handover(int)',
    'pf_sees_subject(text)', 'pf_code_agency()', 'pf_move_order(text, int)'] loop
    execute format('alter function %s set search_path = %I, pg_temp', f, s);
  end loop;
end $d$;
-- 2) Only managers (own agency) and the owner record customer payments (recordCustomerPayment, recordCod).
drop policy if exists pf_insert on c_ledger_customer;
create policy pf_insert on c_ledger_customer for insert to pf_app with check (pf_all() or (pf_role() = 'manager' and pf_in_agency(agency_id)));
`;

// Migration 029 (audit 2026-12-06). A driver or partner sees only the boxes of their own trip, but an order's status and
// the "all boxes on this trip" check need EVERY box of the order, or an order split over two trips is demoted
// (checked) or handed to Ellie with a box still at the warehouse. The order itself must be visible to the caller.
// Also: one Ellie tracking number belongs to one order, whoever writes it (the RLS-blind existence check could not say).
export const RLS_029_SQL = `
create or replace function pf_order_boxes(codes text[])
  returns table (order_code text, box_code text, box_status text, trip_code text, parcels int)
  language sql stable security definer as $f$
  select i.order_code, i.box_code, b.status::text, b.trip_code::text, i.parcels
    from c_box_items i join c_boxes b on b.code = i.box_code
   where i.order_code = any(codes) and pf_sees_order(i.order_code) $f$;
revoke execute on function pf_order_boxes(text[]) from public;
grant execute on function pf_order_boxes(text[]) to pf_app;
do $d$
begin
  execute format('alter function pf_order_boxes(text[]) set search_path = %I, pg_temp', current_schema());
end $d$;
create unique index if not exists c_orders_ellie_tracking_uq on c_orders (ellie_tracking) where ellie_tracking is not null;
`;
