import { randomUUID } from "node:crypto";
import type { StaffActor } from "@/server/audit";
import type { Db } from "@/server/db";
import * as co from "@/server/c/orders";
import * as md from "@/server/c/media";

// Plan 09 steps every flow now goes through, done the way the screens do them (no shortcuts in the database).

/** Customer sends a photo, the agency quotes, the customer accepts the quote and the terms: goods may leave. */
export async function quoteAccepted(db: Db, staff: StaffActor, code: string, token: string, feeVnd = 120000) {
  await md.recordMedia(db, { type: "customer", orderCode: code, method: "link" }, { id: randomUUID(), owner: `order:${code}`, purpose: "declare", kind: "photo", fileName: "goi-hang.jpg", mime: "image/jpeg", sizeBytes: 2000 });
  await co.quoteOrder(db, staff, code, { feeVnd });
  await co.confirmQuote(db, token, { termsAccepted: true, feeVnd });
}

/** Warehouse photographs the opened goods before saving the count. */
export async function inspected(db: Db, staff: StaffActor, code: string) {
  await md.recordMedia(db, staff, { id: randomUUID(), owner: `order:${code}`, purpose: "inspect", kind: "photo", fileName: "kiem.jpg", mime: "image/jpeg", sizeBytes: 2000 });
}
