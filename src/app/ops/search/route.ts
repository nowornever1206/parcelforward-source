import { NextResponse, type NextRequest } from "next/server";
import { ORDER_LIST, searchTarget } from "@/server/c/search";
import { audit } from "@/server/audit";
import { termKey } from "@/server/auth";
import { getDb } from "@/server/db";
import { ORDER_FILTER_COOKIE, currentUser, orderFilterCookieOptions } from "@/server/session";

// The header search box (H3.6) and the order list filter post here (unit 03: POST, so a phone or name typed
// never lands in the address bar, history or server logs). It redirects to the right page; when that page
// is the order list, the term rides in the short-lived pf_q cookie. list=1 (the list's own filter form)
// filters without jumping to a single match and keeps the status chip.
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  // Control characters (a NUL from a scanner or a script) are dropped here: the database guard refuses them and this
  // handler has no screen to show that refusal on, so the user got a blank 500 page (QA 17/12/2026).
  const term = String(form?.get("q") ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100);
  const listOnly = form?.get("list") === "1";
  const status = String(form?.get("status") ?? "").replace(/[^a-z_]/g, "").slice(0, 30);
  const user = await currentUser();
  // A relative Location: behind Caddy request.url is the app's inner address (https://0.0.0.0:3000), which the
  // browser's form-action rule refused, so search silently did nothing (red team 17/12/2026).
  const go = (path: string) => new NextResponse(null, { status: 303, headers: { Location: path } });
  if (!user || !["admin", "manager", "staff", "driver"].includes(user.role)) return go("/login");
  const db = await getDb();
  const target = listOnly ? ORDER_LIST : await searchTarget(db, user, term);
  // Unit 10a (M6): the header search leaves a trace (term as a keyed hash, where it led); the list logs its own view.
  if (term && !listOnly) await audit(db, user, "c.search", null, "success", { termKey: termKey("q", term), target: target.split("/")[2] ?? "orders" });
  if (target !== ORDER_LIST) return go(target);
  const res = go(listOnly && status ? `${ORDER_LIST}?status=${status}` : ORDER_LIST);
  if (term) res.cookies.set(ORDER_FILTER_COOKIE, term, orderFilterCookieOptions);
  else res.cookies.set(ORDER_FILTER_COOKIE, "", { ...orderFilterCookieOptions, maxAge: 0 });
  return res;
}
