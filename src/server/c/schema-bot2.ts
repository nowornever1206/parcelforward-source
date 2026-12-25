// Migration 003_bot2: hard block for missing boxes (H1.3) and order cancel with reason (H1.4).
// Self-contained: only adds columns and widens one check constraint.

export const BOT2_SQL = `
alter table c_boxes drop constraint c_boxes_status_check;
alter table c_boxes add constraint c_boxes_status_check check (status in ('open','sealed','in_trip','handed','held'));
alter table c_boxes add column held_prev_status text;
alter table c_boxes add column held_trip_code text references c_trips(code);
alter table c_boxes add column held_reason text;
alter table c_boxes add column held_at timestamptz;
alter table c_boxes add column held_incident_id int references c_incidents(id);

alter table c_orders add column cancel_reason text;
alter table c_orders add column cancelled_at timestamptz;
alter table c_orders add column cancelled_by int references staff_users(id);
`;
