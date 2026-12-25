// Unit 10a: step-up time per session (5 minutes, server-side), a browser label for the session list, receiver
// changes held for the owner, devices bound after an owner-regenerated link, and indexes for the owner audit screen.
export const SECURITY_10A_SQL = `
alter table sessions add column stepup_at timestamptz;
alter table sessions add column label text;
create index sessions_user on sessions(user_id);

create table c_pii_pending (
  id serial primary key,
  order_code text not null references c_orders(code) on delete cascade,
  changes jsonb not null,
  reason text not null,
  requested_by int not null references staff_users(id),
  created_at timestamptz not null default now(),
  decided_by int references staff_users(id),
  decided_at timestamptz,
  outcome text check (outcome in ('approved','rejected'))
);
create unique index c_pii_pending_open on c_pii_pending(order_code) where decided_at is null;
alter table c_pii_pending enable row level security;

alter table c_orders add column link_owner_regen_at timestamptz;
alter table c_link_devices add column owner_regen boolean not null default false;

create index audit_at_idx on audit_log (at desc);
create index audit_actor_idx on audit_log (actor_id, at desc);
`;
