// Migrations owned by the administration work (plan 07: B5, G1). Appended after 002 / 003.

// Wrong-attempt counters for the 6-digit receive code (per order) and the customer link (per client).
export const C_ATTEMPTS_SQL = `
create table c_attempts (
  key text primary key,
  failures int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);
`;

// G1: the agency manager assigns an order to one staff account ("nhân viên").
export const C_ASSIGN_SQL = `
alter table c_orders add column assigned_user_id int references staff_users(id);
create index c_orders_assigned_idx on c_orders (assigned_user_id);
`;
