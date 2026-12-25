import { CONSOLIDATION_SQL } from "./c/schema";
import { BOT2_SQL } from "./c/schema-bot2";
import { C_ASSIGN_SQL, C_ATTEMPTS_SQL } from "./c/schema-bot3";
import { RETENTION_SQL } from "./c/schema-bot2-retention";
import { R3_CONSENT_SQL } from "./c/schema-r3-consent";
import { ERASE_SQL } from "./c/schema-r3-erase";
import { CLIENT_OPS_SQL } from "./c/schema-client-ops";
import { R09_QUOTE_SQL } from "./c/schema-r09-quote";
import { PRICING_SQL } from "./pricing/schema-pricing";
import { MVP_INTL_SQL } from "./c/schema-mvp-intl";
import { CUSTODY_MOVES_SQL } from "./c/schema-custody-moves";
import { GROWTH_SQL } from "./c/schema-growth";
import { EGM_HARDENING_SQL, V2_FULL_SQL } from "./c/schema-v2-full";
import { AUDIT_1121_INDEX_SQL, AUDIT_1121_SQL, PII_HISTORY_SQL } from "./c/schema-audit-1121";
import { MEDIA_UPLOADS_SQL } from "./c/schema-leak-03";
import { CACHE_PAGING_SQL } from "./c/schema-cache-04";
import { WEB_PUSH_SQL } from "./c/schema-push-07";
import { TRANSFER_STATEMENT_SQL } from "./c/schema-transfer-09";
import { SECURITY_10A_SQL } from "./c/schema-security-10a";
import { RLS_027_SQL, RLS_028_SQL, RLS_029_SQL, RLS_10B_SQL } from "./c/schema-rls-10b";
import { CUSTOMER_LOGIN_SQL } from "./c/schema-customer-login";

// Database schema, applied in order. Plain PostgreSQL so it can move to Supabase later.
// Append-only tables (audit_log, payments, quotes) are protected by triggers: no UPDATE or DELETE.

export const MIGRATIONS: { id: string; sql: string }[] = [
  {
    id: "001_core",
    sql: `
create table staff_users (
  id serial primary key,
  email text not null unique,
  name text not null,
  role text not null check (role in ('staff', 'admin')),
  password_hash text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table sessions (
  token_hash text primary key,
  user_id int not null references staff_users(id),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table countries (
  code text primary key,
  name_vi text not null,
  name_en text not null,
  active boolean not null default true,
  min_price_vnd int not null default 0 check (min_price_vnd >= 0)
);

-- Weight tiers in half-kilogram units (integer) so no floating point is involved.
create table rate_tiers (
  id serial primary key,
  country_code text not null references countries(code),
  from_half_kg int not null check (from_half_kg >= 0),
  to_half_kg int check (to_half_kg is null or to_half_kg >= from_half_kg),
  per_kg_vnd int not null check (per_kg_vnd >= 0)
);

create table categories (
  id serial primary key,
  name_vi text not null,
  name_en text not null,
  active boolean not null default true
);

create table orders (
  code text primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  stage text not null default 'created'
    check (stage in ('created','received','inspecting','processed','dispatched','completed','cancelled')),
  quote_state text not null default 'estimated'
    check (quote_state in ('estimated','awaiting_confirmation','confirmed','not_required','rejected')),
  country_code text not null references countries(code),
  sender_name text not null,
  sender_phone text not null,
  sender_phone_norm text not null,
  sender_email text not null,
  sender_address text not null,
  recipient_name text not null,
  recipient_phone text not null,
  recipient_email text not null,
  recipient_address text not null,
  recipient_postal text not null,
  received_parcel_count int,
  receive_note text,
  received_at timestamptz,
  inspection_started_at timestamptz,
  processed_at timestamptz,
  dispatched_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  reject_reason text,
  confirmation_verified_at timestamptz,
  confirmation_verified_by int references staff_users(id),
  carrier text,
  tracking text
);
create index orders_phone_idx on orders (sender_phone_norm);
create index orders_stage_idx on orders (stage);

create table parcels (
  id serial primary key,
  order_code text not null references orders(code),
  seq int not null,
  declared_kg numeric(10,2) not null check (declared_kg > 0),
  declared_l numeric(10,1) not null check (declared_l > 0),
  declared_w numeric(10,1) not null check (declared_w > 0),
  declared_h numeric(10,1) not null check (declared_h > 0),
  actual_kg numeric(10,2) check (actual_kg > 0),
  actual_l numeric(10,1) check (actual_l > 0),
  actual_w numeric(10,1) check (actual_w > 0),
  actual_h numeric(10,1) check (actual_h > 0),
  unique (order_code, seq)
);

create table items (
  id serial primary key,
  order_code text not null references orders(code),
  name text not null,
  category_id int references categories(id),
  qty int not null check (qty > 0),
  declared_value_vnd int not null check (declared_value_vnd >= 0),
  result text check (result in ('ok','missing','wrong','damaged')),
  actual_qty int check (actual_qty >= 0),
  note text
);

create table extra_items (
  id serial primary key,
  order_code text not null references orders(code),
  name text not null,
  qty int not null default 1 check (qty > 0),
  created_at timestamptz not null default now()
);

create table quotes (
  id serial primary key,
  order_code text not null references orders(code),
  kind text not null check (kind in ('estimate','official')),
  billable_half_kg int not null,
  per_kg_vnd int,
  min_price_vnd int not null,
  packaging_fee_vnd int not null,
  base_vnd numeric(14,1) not null,
  total_vnd int not null,
  snapshot jsonb not null,
  created_at timestamptz not null default now()
);

create table payments (
  id serial primary key,
  order_code text not null references orders(code),
  amount_vnd int not null check (amount_vnd <> 0),
  method text not null,
  reference text,
  kind text not null check (kind in ('payment','adjustment')),
  reason text,
  recorded_by int not null references staff_users(id),
  created_at timestamptz not null default now()
);

create table incidents (
  id serial primary key,
  order_code text not null references orders(code),
  type text not null,
  blocking boolean not null,
  status text not null default 'open' check (status in ('open','closed')),
  reason text not null,
  item_id int references items(id),
  opened_by int references staff_users(id),
  opened_at timestamptz not null default now(),
  closed_by int references staff_users(id),
  closed_at timestamptz,
  resolution text
);

create table media (
  id text primary key,
  order_code text not null references orders(code),
  kind text not null check (kind in ('photo','video')),
  step text not null check (step in ('receive','inspect','pack','other')),
  file_name text not null,
  mime text not null,
  size_bytes bigint not null,
  uploaded_by int not null references staff_users(id),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by int references staff_users(id),
  delete_reason text
);

create table audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor_type text not null check (actor_type in ('staff','customer','system')),
  actor_id int,
  actor_label text,
  order_code text,
  action text not null,
  outcome text not null check (outcome in ('success','failure')),
  detail jsonb not null default '{}'::jsonb
);
create index audit_order_idx on audit_log (order_code, at);

create table lookup_attempts (
  key text primary key,
  failures int not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz
);

create function forbid_change() returns trigger language plpgsql as $$
begin
  raise exception 'append-only table: % cannot be changed', tg_table_name;
end $$;

create trigger audit_log_append_only before update or delete on audit_log
  for each row execute function forbid_change();
create trigger payments_append_only before update or delete on payments
  for each row execute function forbid_change();
create trigger quotes_append_only before update or delete on quotes
  for each row execute function forbid_change();
`,
  },
  { id: "002_consolidation", sql: CONSOLIDATION_SQL },
  { id: "003_bot2", sql: BOT2_SQL },
  { id: "004_bot3_attempts", sql: C_ATTEMPTS_SQL },
  { id: "005_bot3_assign", sql: C_ASSIGN_SQL },
  { id: "006_bot2_retention", sql: RETENTION_SQL },
  { id: "008_r3_consent", sql: R3_CONSENT_SQL },
  { id: "009_r3_erase", sql: ERASE_SQL },
  { id: "010_client_ops", sql: CLIENT_OPS_SQL },
  { id: "011_r09_quote", sql: R09_QUOTE_SQL },
  { id: "012_pricing", sql: PRICING_SQL },
  { id: "013_mvp_intl", sql: MVP_INTL_SQL },
  { id: "014_custody_moves", sql: CUSTODY_MOVES_SQL },
  { id: "015_growth", sql: GROWTH_SQL },
  { id: "016_v2_full", sql: V2_FULL_SQL },
  { id: "017_egm_hardening", sql: EGM_HARDENING_SQL },
  { id: "018_audit_1121", sql: AUDIT_1121_SQL },
  { id: "019_audit_indexes", sql: AUDIT_1121_INDEX_SQL },
  { id: "020_pii_history", sql: PII_HISTORY_SQL },
  { id: "021_media_uploads", sql: MEDIA_UPLOADS_SQL },
  { id: "022_cache_paging", sql: CACHE_PAGING_SQL },
  { id: "023_web_push", sql: WEB_PUSH_SQL },
  { id: "024_transfer_statement", sql: TRANSFER_STATEMENT_SQL },
  { id: "025_security_10a", sql: SECURITY_10A_SQL },
  { id: "026_rls_10b", sql: RLS_10B_SQL },
  { id: "027_rls_writes", sql: RLS_027_SQL },
  { id: "028_rls_hardening", sql: RLS_028_SQL },
  { id: "029_order_boxes_tracking", sql: RLS_029_SQL },
  // Owner decision 12/12/2026: an order a customer starts on the public page has no staff creator.
  { id: "030_public_request", sql: "alter table c_orders alter column created_by drop not null;" },
  // Owner decision 12/12/2026: customers sign in with Google before the link opens.
  { id: "031_customer_google", sql: CUSTOMER_LOGIN_SQL },
  // Owner decision 13/12/2026: the customer picks where the goods go; the route is picked from it. A domestic route
  // lists the provinces it delivers to (empty = any province).
  { id: "032_route_destinations", sql: "alter table routes add column if not exists dest_provinces text[] not null default '{}';" },
];
