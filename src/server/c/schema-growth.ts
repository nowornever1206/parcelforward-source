// Growth over months (load simulation 20/11/2026). Screens that read "all history" slowed down as data piled
// up (the COD book took 3.4 s at 100,000 orders), so:
//  - c_orders.cod_settled_at: when an order's COD stopped moving (order finished and every đồng collected has
//    been paid to the customer). The COD book shows unsettled orders plus the last 30 days of settled ones,
//    instead of every COD order ever made. Kept current by refreshCodSettled (core.ts).
//  - indexes for the order list (newest first), reports by day, and the agency ledger.
export const GROWTH_SQL = `
alter table c_orders add column cod_settled_at timestamptz;

update c_orders o set cod_settled_at = coalesce(o.delivered_at, o.updated_at)
 where o.cod_vnd > 0 and o.status in ('delivered','refused','cancelled')
   and coalesce((select sum(amount_vnd) from c_ledger_cod l where l.order_code = o.code and l.stage = 'collected'), 0)
     = coalesce((select sum(amount_vnd) from c_ledger_cod l where l.order_code = o.code and l.stage = 'paid_to_customer'), 0);

create index c_orders_cod_open_idx on c_orders (cod_settled_at) where cod_vnd > 0;
create index c_orders_agency_updated_idx on c_orders (agency_id, updated_at desc);
create index c_orders_updated_idx on c_orders (updated_at desc);
create index c_orders_agency_created_idx on c_orders (agency_id, created_at);
create index c_orders_agency_delivered_idx on c_orders (agency_id, delivered_at);
create index c_boxes_agency_sealed_idx on c_boxes (agency_id, sealed_at);
create index c_ledger_agency_agency_idx on c_ledger_agency (agency_id, id);
create index c_ledger_agency_created_idx on c_ledger_agency (agency_id, created_at);
create index c_ledger_cod_order_idx on c_ledger_cod (order_code, stage);
create index c_ledger_cod_created_idx on c_ledger_cod (created_at);
`;
