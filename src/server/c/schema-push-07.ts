// Unit 07: one Web Push subscription per browser (the endpoint), tied to the session that turned it on so it
// goes away with that session: logout on the device, deactivation, password reset, expired-session cleanup.
export const WEB_PUSH_SQL = `
create table c_push_subscriptions (
  endpoint text primary key,
  user_id int not null references staff_users(id),
  session_hash text not null references sessions(token_hash) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index c_push_subscriptions_user on c_push_subscriptions(user_id);
create index c_push_subscriptions_session on c_push_subscriptions(session_hash);
alter table c_push_subscriptions enable row level security;
`;
