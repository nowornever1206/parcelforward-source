// Migration 031 (owner decision 12/12/2026): customers sign in with Google; sessions; which account owns which
// order (src/server/c/customerAuth.ts). Not RLS-covered: read and written only by the server, as the system.
export const CUSTOMER_LOGIN_SQL = `
-- A phone + password version of this (same day, never deployed) may exist on a local test database: clear it.
drop table if exists c_customer_sessions, c_customer_orders;
alter table c_customers drop column if exists password_hash;
create table if not exists c_customer_accounts (
  id serial primary key,
  google_sub text not null unique,
  email text not null,
  name text,
  created_at timestamptz not null default now(),
  last_login_at timestamptz not null default now()
);
create table if not exists c_customer_sessions (
  token_hash text primary key,
  account_id int not null references c_customer_accounts(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists c_customer_sessions_account on c_customer_sessions(account_id);
create table if not exists c_customer_orders (
  order_code text primary key references c_orders(code) on delete cascade,
  account_id int not null references c_customer_accounts(id) on delete cascade,
  claimed_at timestamptz not null default now()
);
create index if not exists c_customer_orders_account on c_customer_orders(account_id);
`;
