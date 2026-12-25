import type { ReactNode } from "react";
import { signedInCustomer } from "@/server/c/customerGate";
import { SignInPanel } from "./SignInPanel";

// Server-side gate for customer pages: no Google sign-in, no content (owner decision 13/12/2026).
export async function CustomerGate({ next, page, note, children }: { next: string; /** Signed out: show as a full page with this heading. */ page?: string; note?: ReactNode; children: ReactNode }) {
  if (await signedInCustomer()) return <>{children}</>;
  const card = <div className="card card-pad"><SignInPanel next={next} note={note} /></div>;
  if (!page) return card;
  return (
    <div className="pub-wrap">
      <div className="narrow stack-lg">
        <h1>{page}</h1>
        {card}
      </div>
    </div>
  );
}
