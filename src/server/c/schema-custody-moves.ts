// History of who held each parcel/box (security review 20/11/2026).
// c_custody answers "who holds this right now" and is overwritten on every hand-over, so the chain was
// lost: when a parcel goes missing between the agency, the collection driver and the transfer partner,
// nobody could show whose hands it passed through. This table keeps one append-only row per change, with
// the handover or trip it happened under. Append-only like the money ledgers: the same trigger refuses
// UPDATE and DELETE, so nobody can tidy the chain afterwards.
export const CUSTODY_MOVES_SQL = `
create table c_custody_moves (
  id bigserial primary key,
  subject text not null,                      -- 'parcel:<code>' | 'box:<code>'
  from_kind text,                             -- null = first time we take it in
  from_user_id int references staff_users(id),
  to_kind text not null check (to_kind in ('customer','user')),
  to_user_id int references staff_users(id),
  reason text not null,                        -- declare | pickup | handover | box | trip | ellie | ...
  handover_id int references c_handovers(id),
  trip_code text references c_trips(code),
  at timestamptz not null default now()
);
create index c_custody_moves_subject on c_custody_moves (subject, id);
create index c_custody_moves_at on c_custody_moves (at);

create trigger c_custody_moves_append_only before update or delete on c_custody_moves
  for each row execute function forbid_change();
`;
