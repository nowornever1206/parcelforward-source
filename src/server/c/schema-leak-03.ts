// Unit 03: uploads that started but were never recorded in c_media. A row is written when an upload starts
// (blob "prepare" or before the disk stream) and removed when the file is recorded; rows left behind mark
// orphan files that the sweep (sweepUnfinishedUploads, run with the SLA sweep) deletes.
export const MEDIA_UPLOADS_SQL = `
create table c_media_uploads (
  id text primary key,
  owner text not null,
  ext text not null,
  created_at timestamptz not null default now()
);
create index c_media_uploads_created_idx on c_media_uploads (created_at);
`;
