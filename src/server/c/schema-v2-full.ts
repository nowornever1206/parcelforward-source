// Full-spec upgrade migration (016):
//  - Global customer directory by normalized phone (Spec 5.2: cross-agency address prefill, zero cross-agency order leaks)
//  - 2–3 digit agency codes (Spec 2)
//  - Agency-specific customer pricing table (Spec 5.1 Ledger 1 own pricing vs Ledger 2 owner freight)
//  - SPX Master Bagging (grouping sealed boxes under 1 master bag seal for high-volume trip handovers)
//  - Real offline scan timestamps (client_at) on handover items & client_ops
//  - SWE performance indexes on hot consolidation query paths

export const V2_FULL_SQL = `
-- 1. Agency codes: allow 2 or 3 numeric digits (e.g. 01, 02, 105)
alter table agencies drop constraint if exists agencies_code_check;
alter table agencies add constraint agencies_code_check check (code ~ '^[0-9]{2,3}$');

-- 2. Global customer profile keyed by normalized phone (Spec 5.2)
create table if not exists c_customers (
  id serial primary key,
  code text not null unique,
  phone_norm text not null unique,
  phone_display text not null,
  full_name text,
  default_address text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table c_orders add column if not exists customer_id int references c_customers(id);
create index if not exists c_orders_customer_idx on c_orders (customer_id);

-- 3. Agency-own customer rate table (Spec 5.1 Ledger 1: independent from owner route freight)
create table if not exists c_agency_rates (
  agency_id int not null references agencies(id),
  route_id int not null references routes(id),
  rate_per_kg_vnd int not null default 0 check (rate_per_kg_vnd >= 0),
  min_fee_vnd int not null default 0 check (min_fee_vnd >= 0),
  updated_by int references staff_users(id),
  updated_at timestamptz not null default now(),
  primary key (agency_id, route_id)
);

-- 4. SPX Master Bagging ("Mã bao tổng / Mã lồng"): group sealed boxes under 1 seal
create table if not exists c_master_bags (
  code text primary key,
  ext_code text not null unique,
  agency_id int not null references agencies(id),
  route_id int not null references routes(id),
  status text not null default 'open' check (status in ('open','sealed','in_trip','handed','held')),
  seal_no text,
  sealed_at timestamptz,
  sealed_by int references staff_users(id),
  arrival_seal_no text,
  arrival_at timestamptz,
  arrival_by int references staff_users(id),
  trip_code text references c_trips(code),
  created_by int not null references staff_users(id),
  created_at timestamptz not null default now()
);
alter table c_boxes add column if not exists bag_code text references c_master_bags(code);
create index if not exists c_boxes_bag_idx on c_boxes (bag_code);
create index if not exists c_master_bags_agency_idx on c_master_bags (agency_id, status);
create index if not exists c_master_bags_trip_idx on c_master_bags (trip_code);

-- 5. Offline-First real scan timestamps preserved on server
alter table c_handover_items add column if not exists client_at timestamptz;
alter table c_client_ops add column if not exists client_at timestamptz;

-- 6. SWE query performance indexes
create index if not exists c_box_items_box_idx on c_box_items (box_code);
create index if not exists c_box_items_order_idx on c_box_items (order_code);
create index if not exists c_boxes_trip_status_idx on c_boxes (trip_code, status);
create index if not exists c_boxes_held_trip_idx on c_boxes (held_trip_code) where held_trip_code is not null;
create index if not exists c_handovers_trip_status_idx on c_handovers (trip_code, status);
create index if not exists c_handover_items_subject_idx on c_handover_items (subject);
create index if not exists c_orders_agency_status_upd_idx on c_orders (agency_id, status, updated_at);
create index if not exists c_orders_phone_norm_idx on c_orders (sender_phone_norm);
create index if not exists c_notifications_agency_unread_idx on c_notifications (agency_id, read_at) where read_at is null;
create index if not exists c_notifications_user_unread_idx on c_notifications (user_id, read_at) where read_at is null;
create index if not exists c_media_owner_purpose_idx on c_media (owner, purpose);
`;

// Migration 017 (EGM Goldfish Architecture & SWE Hardening):
//  - Revocable customer profile cookie version (`c_customers.profile_version`)
//  - True offline capture timestamp column (`c_media.client_at`)
//  - Drop duplicate redundant indexes from 016; add hot-path SLA, Ledger 1 & Period Report indexes
//  - Backfill c_customers & c_orders.customer_id for any pre-016 orders
export const EGM_HARDENING_SQL = `
alter table c_customers add column if not exists profile_version int not null default 1;
alter table c_media add column if not exists client_at timestamptz;

drop index if exists c_box_items_box_idx;
drop index if exists c_orders_phone_norm_idx;

create index if not exists c_notifications_sla_dedup_idx on c_notifications (kind, subject, created_at desc);
create index if not exists c_ledger_customer_order_idx on c_ledger_customer (order_code);
create index if not exists c_orders_sla_active_idx on c_orders (status, updated_at) where ellie_handed_at is null and erased_at is null;
create index if not exists c_handovers_pending_created_idx on c_handovers (created_at) where status = 'pending';
create index if not exists c_orders_created_at_idx on c_orders (created_at desc);
create index if not exists c_ledger_agency_created_at_idx on c_ledger_agency (created_at desc);

-- Backfill pre-016 non-erased orders into c_customers & link c_orders.customer_id
insert into c_customers (code, phone_norm, phone_display, full_name, default_address)
select distinct on (o.sender_phone_norm)
  'KH-' || upper(substr(md5(o.sender_phone_norm || '-bf'), 1, 6)),
  o.sender_phone_norm,
  o.sender_phone,
  nullif(o.sender_name, ''),
  nullif(o.sender_address, '')
from c_orders o
where o.customer_id is null
  and o.erased_at is null
  and o.sender_phone_norm is not null
  and o.sender_phone_norm not like 'erased:%'
order by o.sender_phone_norm, o.created_at desc
on conflict (phone_norm) do nothing;

update c_orders o
set customer_id = c.id
from c_customers c
where o.customer_id is null
  and o.erased_at is null
  and o.sender_phone_norm = c.phone_norm;
`;
