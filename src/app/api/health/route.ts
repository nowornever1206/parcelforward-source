import { databaseReady, getDb } from "@/server/db";

// Health check for deploy scripts and uptime monitors. Returns no data. Audit 21/11/2026: it used to answer ok
// without touching the database, so update.sh reported success with a broken database or migration.
export async function GET() {
  try {
    const db = await getDb();
    if (!(await databaseReady(db))) return Response.json({ ok: false }, { status: 503 });
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
