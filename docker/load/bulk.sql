-- Bulk TEST data for the Docker stack only: about four months of the approved load squeezed into the two demo
-- agencies. Rows are made up; photos have rows but no files. Run as the postgres superuser:
--   docker exec -i harmony-test-db-1 psql -U postgres -d consolidation -v n=60000 < docker/load/bulk.sql
\set ON_ERROR_STOP on
\timing on
begin;
create temp table o as
select n, 'Q' || substr(h, 1, 3) || '-' || substr(h, 4, 4) || '-X' as code, 1 + (n % 2) as agency,
       now() - (random() * interval '120 days') as at, 1 + (n % 4) as parcels,
       case when n % 100 < 82 then 'delivered' when n % 100 < 86 then 'handed' when n % 100 < 89 then 'in_trip' when n % 100 < 92 then 'boxed'
            when n % 100 < 95 then 'checked' when n % 100 < 97 then 'received' when n % 100 < 98 then 'blocked' when n % 100 < 99 then 'declared' else 'cancelled' end as status
from (select n, lpad(upper(to_hex(n + 1048576)), 7, '0') as h from generate_series(1, :n) n) s;

insert into c_orders (code, created_at, updated_at, origin_agency_id, agency_id, route_id, status, link_token_hash, link_expires_at, pickup_code,
  sender_name, sender_phone, sender_phone_norm, receiver_name, receiver_phone, declared_parcels, checked_parcels, declared_weight_kg, checked_weight_kg, declared_at, pic_user_id, created_by)
select code, at, at, agency, agency, 1, status, 'bulk-' || code, at + interval '7 days', '123456',
  'Người gửi ' || n, '09' || lpad((n % 100000000)::text, 8, '0'), '09' || lpad((n % 100000000)::text, 8, '0'), 'Người nhận ' || n, '0909000000',
  parcels, case when status in ('draft', 'declared', 'received', 'cancelled') then null else parcels end, parcels * 2.5,
  case when status in ('draft', 'declared', 'received', 'cancelled') then null else parcels * 2.5 end, at,
  case agency when 1 then 3 else 6 end, case agency when 1 then 2 else 5 end
from o;

insert into c_parcels (code, order_code, seq) select code || '-P' || s, code, s from o, generate_series(1, o.parcels) s;
-- Goods still on the way are in someone's hands: warehouse staff, a few with the agency's driver.
insert into c_custody (subject, holder_kind, holder_user_id, since)
select 'parcel:' || code || '-P' || s, 'user', case when n % 50 = 0 then (case agency when 1 then 4 else 7 end) else (case agency when 1 then 3 else 6 end) end, at
from o, generate_series(1, o.parcels) s where status not in ('delivered', 'cancelled', 'declared');

create temp table b as
select g as n, lpad((1 + g % 2)::text, 2, '0') || '-QB' || lpad(upper(to_hex(g)), 5, '0') as code, 1 + (g % 2) as agency from generate_series(1, :n / 3) g;
insert into c_boxes (code, ext_code, agency_id, route_id, status, weight_kg, l, w, h, seal_no, sealed_at, sealed_by, created_by, created_at)
select code, 'XQB' || lpad(upper(to_hex(n)), 7, '0'), agency, 1, case when n % 20 = 0 then 'sealed' when n % 33 = 0 then 'open' else 'handed' end, 18, 50, 40, 30,
  'S' || n, now() - (random() * interval '120 days'), case agency when 1 then 3 else 6 end, case agency when 1 then 3 else 6 end, now() - (random() * interval '120 days')
from b;
-- Each box holds up to three orders of its own agency that got as far as a box.
insert into c_box_items (box_code, order_code, parcels)
select b.code, x.code, x.parcels
from (select code, parcels, agency, row_number() over (partition by agency order by n) as rn from o where status in ('boxed', 'in_trip', 'handed', 'delivered')) x
join (select code, agency, row_number() over (partition by agency order by n) as rn from b) b on b.agency = x.agency and b.rn = 1 + (x.rn - 1) / 3;

insert into audit_log (at, actor_type, actor_id, actor_label, order_code, action, outcome, detail)
select o.at + (k * interval '3 hours'), 'staff', case o.agency when 1 then 3 else 6 end, 'Kho', o.code,
  (array['c.order.viewed', 'c.order.viewed', 'c.order.viewed', 'c.order.received', 'c.order.check_started', 'c.order.checked', 'c.media.viewed', 'c.box.added', 'c.order.viewed', 'c.handover.confirmed'])[k], 'success', '{}'::jsonb
from o, generate_series(1, 10) k;

insert into c_ledger_agency (agency_id, kind, amount_vnd, box_code, note, recorded_by, created_at, billable_kg, rate_per_kg_vnd)
select agency, 'freight', 180000, code, 'cước thùng', 1, now() - (random() * interval '120 days'), 18, 10000 from b where n % 20 <> 0 and n % 33 <> 0;
insert into c_ledger_agency (agency_id, kind, amount_vnd, note, recorded_by, created_at)
select 1 + (g % 2), 'payment', -5000000, 'đại lý chuyển khoản', 1, now() - (random() * interval '120 days') from generate_series(1, 400) g;

insert into c_media (id, owner, purpose, kind, file_name, mime, size_bytes, uploaded_by, created_at)
select 'bulk' || o.n || '-' || k, 'order:' || o.code, (array['declare', 'inspect'])[k], 'photo', 'anh.jpg', 'image/jpeg', 460000, case o.agency when 1 then 3 else 6 end, o.at
from o, generate_series(1, 2) k;
commit;
analyze;
select (select count(*) from c_orders) as orders, (select count(*) from c_parcels) as parcels, (select count(*) from c_boxes) as boxes, (select count(*) from audit_log) as audit_rows,
       (select count(*) from c_media) as media_rows, pg_size_pretty(pg_database_size('consolidation')) as db_size;
