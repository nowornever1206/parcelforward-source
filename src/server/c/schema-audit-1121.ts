// 018 (audit 21/11/2026).
// 1) The customer link was the only key to the declaration, and agency staff keep it
// (they create the order and send the link). Once the customer has declared, the link opens in full only on
// a device the customer used (declared on, or proved by typing the receiver's phone number).
export const AUDIT_1121_SQL = `
create table if not exists c_link_devices (
  secret_hash text primary key,
  order_code text not null references c_orders(code) on delete cascade,
  via text not null check (via in ('declare','verify')),
  created_at timestamptz not null default now()
);
create index if not exists c_link_devices_order on c_link_devices(order_code);
alter table c_orders add column if not exists link_verify_fails int not null default 0;

-- Receiver-pays freight (plan decision Q20: "cước thu đầu nhận đi chung sổ thu hộ nhưng tách dòng"): the
-- partner collects it with the COD, it travels partner -> owner -> agency on the same book, on its own lines.
alter table c_ledger_cod add column if not exists kind text not null default 'cod' check (kind in ('cod','freight'));
`;

// 019 (audit 21/11/2026): lookups that scanned whole tables. Incidents are looked up by subject (retention
// holds, held boxes, order pages); the current holder by user (what a driver/staff member still holds).
export const AUDIT_1121_INDEX_SQL = `
create index if not exists c_incidents_subject_idx on c_incidents (subject);
create index if not exists c_custody_holder_idx on c_custody (holder_user_id);
`;

// 020 (audit 21/11/2026): the customer's old and new details from declaration changes and order edits lived in
// the append-only audit log, so a privacy erase could never remove them. They now sit here (the audit log keeps
// only which field changed and a reference), and eraseSubject deletes them.
export const PII_HISTORY_SQL = `
create table if not exists c_pii_history (
  ref text primary key,
  order_code text not null references c_orders(code),
  field text not null,
  from_value jsonb,
  to_value jsonb,
  at timestamptz not null default now()
);
create index if not exists c_pii_history_order on c_pii_history (order_code);
`;
