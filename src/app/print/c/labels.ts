import QRCode from "qrcode";
import { boxDetail } from "@/server/c/boxes";
import { orderDetail } from "@/server/c/orders";
import { getDb } from "@/server/db";
import type { requirePageUser } from "@/server/session";
import type { LabelRequest } from "./labelParams";

// Label sheets and the on-screen label view show ONLY the code and its QR: no customer, address
// or contents, so a label lying on a box tells a stranger nothing.

export type Label = { code: string; qr: string };

// Resolves the requested orders (one label per parcel) and boxes (external code) through the same
// access checks as their pages; codes the user may not see are silently left out.
export async function resolveLabels(user: Awaited<ReturnType<typeof requirePageUser>>, req: LabelRequest): Promise<Label[]> {
  const db = await getDb();
  const codes: string[] = [];
  for (const o of req.orders) {
    const d = await orderDetail(db, user, o).catch(() => null);
    if (d) codes.push(...d.parcels.map((p) => p.code));
  }
  for (const b of req.boxes) {
    const d = await boxDetail(db, user, b).catch(() => null);
    if (d) codes.push(d.extCode);
  }
  const all = codes.flatMap((c) => Array.from({ length: req.copies }, () => c));
  return Promise.all(all.map(async (code) => ({ code, qr: await QRCode.toString(code, { type: "svg", margin: 0, errorCorrectionLevel: "M" }) })));
}
