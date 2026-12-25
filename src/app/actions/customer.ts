"use server";

import { ServiceError } from "@/server/audit";
import { requireCustomer } from "@/server/c/customerGate";
import { customerToken, lookupOrder } from "@/server/auth";
import { asCustomer, getDb } from "@/server/db";
import { clientKey } from "@/server/clientKey";
import { newOrderGate } from "@/server/c/limits";
import { confirmQuote, createOrder, rejectQuote, type CreateOrderInput } from "@/server/orders";
import { customerOrderCode, setCustomerCookie } from "@/server/session";
import { safe, type ActionResult } from "./result";

export async function createOrderAction(input: CreateOrderInput): Promise<ActionResult<{ code: string }>> {
  return safe(async () => {
    await requireCustomer();
    const db = await getDb();
    await newOrderGate(db, await clientKey());
    const { code } = await createOrder(db, input);
    // The browser that created the order may view it right away.
    await setCustomerCookie(customerToken(code));
    return { code };
  });
}

export async function lookupAction(code: string, phone: string): Promise<ActionResult<{ code: string }>> {
  return safe(async () => {
    await requireCustomer();
    const found = await lookupOrder(await getDb(), String(code), String(phone));
    await setCustomerCookie(customerToken(found.code));
    return found;
  });
}

async function requireCustomerAccess(code: string) {
  const allowed = await customerOrderCode();
  if (allowed !== code) throw new ServiceError("Phiên tra cứu đã hết hạn. Hãy nhập lại mã đơn và số điện thoại.", "auth");
}

export async function confirmQuoteAction(code: string): Promise<ActionResult> {
  return safe(async () => {
    await requireCustomerAccess(code);
    await confirmQuote(asCustomer(await getDb(), code), code);
    return null;
  });
}

export async function rejectQuoteAction(code: string, reason: string): Promise<ActionResult> {
  return safe(async () => {
    await requireCustomerAccess(code);
    await rejectQuote(asCustomer(await getDb(), code), code, String(reason));
    return null;
  });
}
