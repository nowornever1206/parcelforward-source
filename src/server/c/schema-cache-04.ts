// Unit 04: one version for the shared configuration each server process keeps in memory (src/server/cache.ts).
// Every write to a cached table bumps it in the same transaction (statement trigger), so a copy is never used
// after a committed change, whichever process or script made it. New numbers come from a sequence: a number
// taken by a rolled-back write is never reused. id differs per database (tests open many in one process).
// agencies: only the columns the cache reads (box_seq is bumped on every new box).
export const CACHE_PAGING_SQL = `
create sequence config_version_seq;
create table config_version (
  id uuid not null default gen_random_uuid(),
  v bigint not null default nextval('config_version_seq')
);
insert into config_version default values;
alter table config_version enable row level security;

create function bump_config_version() returns trigger language plpgsql as $$
begin
  update config_version set v = nextval('config_version_seq');
  return null;
end $$;

create trigger settings_config_version after insert or update or delete or truncate on settings
  for each statement execute function bump_config_version();
create trigger routes_config_version after insert or update or delete or truncate on routes
  for each statement execute function bump_config_version();
create trigger agencies_config_version after insert or delete or truncate on agencies
  for each statement execute function bump_config_version();
create trigger agencies_config_version_upd after update of code, name, active on agencies
  for each statement execute function bump_config_version();
create trigger price_lists_config_version after insert or update or delete or truncate on price_lists
  for each statement execute function bump_config_version();
create trigger price_tables_config_version after insert or update or delete or truncate on price_tables
  for each statement execute function bump_config_version();
create trigger price_cells_config_version after insert or update or delete or truncate on price_cells
  for each statement execute function bump_config_version();

-- Filters without an index (22/11 audit 3d): dashboard notifications, box list, trip lists.
create index c_notifications_user_id_idx on c_notifications (user_id, id desc);
create index c_notifications_agency_id_idx on c_notifications (agency_id, id desc);
create index c_boxes_agency_status_created_idx on c_boxes (agency_id, status, created_at desc);
create index c_boxes_created_idx on c_boxes (created_at desc);
create index c_boxes_held_incident_idx on c_boxes (held_incident_id) where held_incident_id is not null;
create index c_trips_driver_status_idx on c_trips (driver_id, status);
create index c_trips_partner_created_idx on c_trips (partner_id, created_at desc);
create index c_trips_status_created_idx on c_trips (status, created_at desc);
create index c_trips_created_idx on c_trips (created_at desc);
`;
