// Plan 09 (R1, R2, R3, R5, R6): quote then customer confirms, how the customer sends (driver pickup or
// drop-off at the agency), goods that need special handling, terms version, and the inspection photo.
// Orders already declared before this change count as quoted and confirmed, so running work is not stopped.
export const R09_QUOTE_SQL = `
alter table c_orders add column send_mode text not null default 'pickup' check (send_mode in ('pickup','dropoff'));
alter table c_orders add column special_goods jsonb;
alter table c_orders add column quote_fee_vnd bigint check (quote_fee_vnd >= 0 and quote_fee_vnd <= 2000000000);
alter table c_orders add column quote_note text;
alter table c_orders add column quoted_at timestamptz;
alter table c_orders add column quoted_by int references staff_users(id);
alter table c_orders add column quote_confirmed_at timestamptz;
alter table c_orders add column terms_version int;
update c_orders set quoted_at = declared_at, quote_confirmed_at = declared_at, quote_fee_vnd = fee_vnd where declared_at is not null;

alter table c_media drop constraint c_media_purpose_check;
alter table c_media add constraint c_media_purpose_check check (purpose in ('declare','seal_departure','seal_arrival','incident','delivery','pack','inspect','other'));

alter table c_handovers drop constraint c_handovers_kind_check;
alter table c_handovers add constraint c_handovers_kind_check check (kind in ('customer_driver','customer_agency','driver_agency','agency_trip','trip_partner'));
`;
