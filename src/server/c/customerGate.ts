import { ServiceError } from "../audit";
import { customerSessionToken, readDb } from "../session";
import { customerForSession } from "./customerAuth";

// Owner decision 13/12/2026: a customer signs in with Google before tracking or starting an order.
export async function signedInCustomer() {
  return customerForSession(await readDb(), await customerSessionToken());
}

export async function requireCustomer() {
  const me = await signedInCustomer();
  if (!me) throw new ServiceError("Bạn cần đăng nhập bằng Google trước.", "auth");
  return me;
}
