// Plan 10 P1: supplier price lists (Ellie), one version per imported file. Only one version is active.
// Quotes later store the version id + their own line amounts, so a new price list never changes old orders.
export const PRICING_SQL = `
create table price_lists (
  id serial primary key,
  supplier text not null,
  source_name text not null,
  sha256 text not null,
  effective_label text,
  status text not null default 'draft' check (status in ('draft','active','retired')),
  summary jsonb not null default '{}',
  imported_by int references staff_users(id),
  imported_at timestamptz not null default now(),
  activated_at timestamptz
);
create unique index price_lists_one_active on price_lists (supplier) where status = 'active';

create table price_tables (
  id serial primary key,
  list_id int not null references price_lists(id) on delete cascade,
  code text not null,
  sheet text not null,
  title text not null,
  kind text not null check (kind in ('steps','brackets','delivery_fee')),
  currency text not null check (currency in ('VND','USD','EUR')),
  columns jsonb not null,
  rows jsonb not null,
  meta jsonb not null default '{}',
  unique (list_id, code)
);

create table price_cells (
  table_id int not null references price_tables(id) on delete cascade,
  row_key text not null,
  col_key text not null,
  amount numeric,
  raw text not null,
  src text not null,
  primary key (table_id, row_key, col_key)
);

create table price_zones (
  list_id int not null references price_lists(id) on delete cascade,
  scheme text not null,
  key text not null,
  zone text not null,
  extra jsonb not null default '{}',
  src text not null
);
create index price_zones_lookup on price_zones (list_id, scheme, key);

create table price_surcharges (
  id serial primary key,
  list_id int not null references price_lists(id) on delete cascade,
  grp text not null,
  label text not null,
  raw text not null,
  low numeric,
  high numeric,
  unit text,
  case_by_case boolean not null,
  not_accepted boolean not null,
  src text not null
);

create table price_notes (
  list_id int not null references price_lists(id) on delete cascade,
  sheet text not null,
  src text not null,
  text text not null
);
`;
