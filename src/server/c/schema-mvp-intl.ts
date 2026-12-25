// Plan 11 (MVP: international orders through Ellie). A route is domestic or international; orders on the
// international route carry the destination country, a foreign address and a declared value, and end with
// "handed to Ellie" (receipt photo + Ellie tracking number) instead of a partner login. Also: TOTP 2FA.
export const MVP_INTL_SQL = `
alter table routes add column kind text not null default 'domestic' check (kind in ('domestic','international'));
insert into routes (code, name, divisor, rate_per_kg_vnd, rate_is_sample, kind)
  select 'INTL-ELLIE', 'Quốc tế qua Ellie', 6000, 0, false, 'international' where exists (select 1 from routes)
  on conflict (code) do nothing;

alter table c_trips alter column partner_id drop not null;

alter table c_orders add column dest_country text;
alter table c_orders add column receiver_city text;
alter table c_orders add column receiver_postcode text;
alter table c_orders add column declared_value_usd numeric(12,2) check (declared_value_usd >= 0);
alter table c_orders add column ellie_tracking text;
alter table c_orders add column ellie_handed_at timestamptz;
alter table c_orders add column ellie_receipt_media_id text;

alter table c_media drop constraint c_media_purpose_check;
alter table c_media add constraint c_media_purpose_check check (purpose in ('declare','seal_departure','seal_arrival','incident','delivery','pack','inspect','ellie_receipt','other'));

alter table staff_users add column totp_secret text;
alter table staff_users add column totp_pending_secret text;
alter table staff_users add column totp_enabled_at timestamptz;
alter table staff_users add column totp_last_step bigint;
`;
