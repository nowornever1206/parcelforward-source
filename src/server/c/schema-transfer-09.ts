// Unit 09: each freight row keeps the billable weight and the rate it was posted with, so a later route edit
// never changes what an agency statement shows for boxes already loaded (Q2). Older rows keep only the note.
// The route divisor stays as the owner set it (Ellie sheets use 6000 for most services); edit it in /ops/routes.
export const TRANSFER_STATEMENT_SQL = `
alter table c_ledger_agency add column billable_kg numeric(10,3);
alter table c_ledger_agency add column rate_per_kg_vnd int;
`;
