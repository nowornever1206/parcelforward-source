// Migration 006_bot2_retention (H2.2 / B11): media files of delivered orders are deleted after the
// retention period; the c_media row stays and is marked purged so the history still shows it existed.
export const RETENTION_SQL = `
alter table c_media add column purged_at timestamptz;
`;
