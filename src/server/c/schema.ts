// Schema for multi-agency consolidation (plans/261117-multi-agency-consolidation). Domestic route model.
// Tables are prefixed c_ so the earlier international single-warehouse flow keeps working untouched.

export const CONSOLIDATION_SQL = `
create table agencies (
  id serial primary key,
  code text not null unique check (code ~ '^[0-9]{2}$'),
  name text not null,
  box_seq int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table staff_users drop constraint staff_users_role_check;
alter table staff_users add constraint staff_users_role_check check (role in ('staff','admin','manager','driver','partner'));
alter table staff_users add column agency_id int references agencies(id);

create table routes (
  id serial primary key,
  code text not null unique,
  name text not null,
  divisor int not null default 5000 check (divisor >= 1000),
  rate_per_kg_vnd int not null default 0 check (rate_per_kg_vnd >= 0),
  rate_is_sample boolean not null default true,
  active boolean not null default true
);

create table c_orders (
  code text primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  origin_agency_id int not null references agencies(id),
  agency_id int not null references agencies(id),
  route_id int not null references routes(id),
  status text not null default 'draft' check (status in
    ('draft','declared','picked_up','received','checking','blocked','checked','boxed','in_trip','handed','delivered','refused','cancelled')),
  blocked_next text,
  block_reason text,
  link_token_hash text not null unique,
  link_expires_at timestamptz not null,
  pickup_code text not null,
  sender_name text,
  sender_phone text not null,
  sender_phone_norm text not null,
  sender_address text,
  receiver_name text,
  receiver_phone text,
  receiver_province text,
  receiver_address text,
  delivery_mode text check (delivery_mode in ('door','depot')),
  payer text check (payer in ('sender','receiver')),
  cod_vnd int not null default 0 check (cod_vnd >= 0),
  declared_parcels int check (declared_parcels > 0),
  declared_items int check (declared_items >= 0),
  declared_weight_kg numeric(10,2) check (declared_weight_kg > 0),
  declared_items_json jsonb,
  declared_note text,
  declared_at timestamptz,
  no_prohibited boolean,
  locked_at timestamptz,
  check_started_at timestamptz,
  check_started_by int references staff_users(id),
  checked_parcels int,
  checked_items int,
  checked_weight_kg numeric(10,2),
  weight_warning boolean not null default false,
  checked_at timestamptz,
  checked_by int references staff_users(id),
  resolved_by int references staff_users(id),
  resolved_at timestamptz,
  resolution text,
  pic_user_id int references staff_users(id),
  fee_vnd int check (fee_vnd >= 0),
  delivered_at timestamptz,
  delivered_cod_vnd int,
  created_by int not null references staff_users(id)
);
create index c_orders_agency_idx on c_orders (agency_id, status);
create index c_orders_phone_idx on c_orders (sender_phone_norm);

create table c_parcels (
  code text primary key,
  order_code text not null references c_orders(code),
  seq int not null,
  unique (order_code, seq)
);

create table c_trips (
  code text primary key,
  route_id int not null references routes(id),
  driver_id int not null references staff_users(id),
  partner_id int not null references staff_users(id),
  status text not null default 'loading' check (status in ('loading','handed','closed')),
  created_by int not null references staff_users(id),
  created_at timestamptz not null default now(),
  handed_at timestamptz,
  closed_at timestamptz
);

create table c_boxes (
  code text primary key,
  ext_code text not null unique,
  agency_id int not null references agencies(id),
  route_id int not null references routes(id),
  status text not null default 'open' check (status in ('open','sealed','in_trip','handed')),
  weight_kg numeric(10,2) check (weight_kg > 0),
  l numeric(10,1) check (l > 0),
  w numeric(10,1) check (w > 0),
  h numeric(10,1) check (h > 0),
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

create table c_box_items (
  box_code text not null references c_boxes(code),
  order_code text not null references c_orders(code),
  parcels int not null check (parcels > 0),
  primary key (box_code, order_code)
);

-- Who holds each parcel / box right now. subject = 'parcel:<code>' or 'box:<code>'.
create table c_custody (
  subject text primary key,
  holder_kind text not null check (holder_kind in ('customer','user')),
  holder_user_id int references staff_users(id),
  since timestamptz not null default now()
);

create table c_handovers (
  id serial primary key,
  kind text not null check (kind in ('customer_driver','driver_agency','agency_trip','trip_partner')),
  agency_id int references agencies(id),
  trip_code text references c_trips(code),
  order_code text references c_orders(code),
  from_user_id int references staff_users(id),
  to_user_id int references staff_users(id),
  status text not null default 'pending' check (status in ('pending','confirmed','cancelled')),
  created_by int not null references staff_users(id),
  created_at timestamptz not null default now(),
  confirmed_by int references staff_users(id),
  confirmed_at timestamptz,
  note text
);

create table c_handover_items (
  handover_id int not null references c_handovers(id),
  subject text not null,
  received boolean not null default false,
  received_at timestamptz,
  primary key (handover_id, subject)
);

create table c_media (
  id text primary key,
  owner text not null,
  purpose text not null check (purpose in ('declare','seal_departure','seal_arrival','incident','delivery','pack','other')),
  kind text not null check (kind in ('photo','video')),
  file_name text not null,
  mime text not null,
  size_bytes bigint not null,
  uploaded_by int references staff_users(id),
  created_at timestamptz not null default now()
);
create index c_media_owner_idx on c_media (owner);

create table c_incidents (
  id serial primary key,
  subject text not null,
  agency_id int references agencies(id),
  type text not null check (type in ('damaged','missing','wrong','refused','seal_mismatch','count_mismatch','other')),
  status text not null default 'open' check (status in ('open','closed')),
  note text not null,
  media_id text references c_media(id),
  stage text,
  holder_user_id int references staff_users(id),
  reported_by int references staff_users(id),
  opened_at timestamptz not null default now(),
  closed_by int references staff_users(id),
  closed_at timestamptz,
  resolution text
);

create table c_notifications (
  id serial primary key,
  agency_id int references agencies(id),
  user_id int references staff_users(id),
  kind text not null,
  subject text,
  message text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

-- Ledger 2: what each agency owes the system owner (freight) minus what it paid.
create table c_ledger_agency (
  id serial primary key,
  agency_id int not null references agencies(id),
  kind text not null check (kind in ('freight','payment','adjustment')),
  amount_vnd int not null check (amount_vnd <> 0),
  trip_code text,
  box_code text,
  note text,
  recorded_by int references staff_users(id),
  created_at timestamptz not null default now()
);

-- Ledger 3: cash on delivery (the sender's money), followed hop by hop.
create table c_ledger_cod (
  id serial primary key,
  order_code text not null references c_orders(code),
  stage text not null check (stage in ('collected','remitted_to_owner','paid_to_agency','paid_to_customer')),
  amount_vnd int not null check (amount_vnd > 0),
  note text,
  recorded_by int references staff_users(id),
  created_at timestamptz not null default now()
);

-- Ledger 1: what the agency charged / received from its own customer.
create table c_ledger_customer (
  id serial primary key,
  order_code text not null references c_orders(code),
  agency_id int not null references agencies(id),
  amount_vnd int not null check (amount_vnd <> 0),
  method text not null,
  note text,
  recorded_by int references staff_users(id),
  created_at timestamptz not null default now()
);

create trigger c_ledger_agency_append_only before update or delete on c_ledger_agency
  for each row execute function forbid_change();
create trigger c_ledger_cod_append_only before update or delete on c_ledger_cod
  for each row execute function forbid_change();
create trigger c_ledger_customer_append_only before update or delete on c_ledger_customer
  for each row execute function forbid_change();
`;
