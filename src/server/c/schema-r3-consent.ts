// C2 (plan 07): when the customer declares, store when they agreed to the data policy and which version.
export const R3_CONSENT_SQL = `
alter table c_orders add column consent_at timestamptz;
alter table c_orders add column consent_policy_version int;
`;
