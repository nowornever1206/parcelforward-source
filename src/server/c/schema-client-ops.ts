// Offline replays (H5): every queued scan carries an id made on the phone. The server records it in the same
// transaction as the work, so sending the same scan twice (reply lost, retried) changes nothing the second time.
export const CLIENT_OPS_SQL = `
create table c_client_ops (
  user_id int not null references staff_users(id),
  op_id text not null,
  action text not null,
  at timestamptz not null default now(),
  primary key (user_id, op_id)
);
`;
