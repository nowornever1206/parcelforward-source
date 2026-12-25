// Migration 009_r3_erase (C3): marks orders whose personal data was erased on the sender's request.
export const ERASE_SQL = `
alter table c_orders add column erased_at timestamptz;
`;
