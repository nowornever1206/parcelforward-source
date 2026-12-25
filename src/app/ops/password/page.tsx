import type { Metadata } from "next";
import { Suspense } from "react";
import { pushConfig } from "@/server/c/push";
import { requirePageUser } from "@/server/session";
import type { Role } from "@/server/audit";
import { PasswordForm } from "./PasswordForm";
import { PushToggle } from "./PushToggle";
import { SessionsLoader, TwoStepLoader } from "./Loaders";

export const metadata: Metadata = { title: "Đổi mật khẩu" };

// Every signed-in account of the consolidation area changes its own password here (H3.5).
// Unit 10a: owner and agency managers MUST turn on two-step sign-in; until then this is the only page they reach.
const ROLES: Role[] = ["admin", "manager", "staff", "driver"];
const gate = { totpSetup: true } as const;

export default function PasswordPage() {
  return (
    <div className="stack-lg" style={{ maxWidth: 480 }}>
      <h1>Đổi mật khẩu</h1>
      <Suspense fallback={null}>
        <TwoStepLoader roles={ROLES} />
      </Suspense>
      <PasswordForm />
      <Suspense fallback={null}>
        <SessionsLoader roles={ROLES} />
      </Suspense>
      <Suspense fallback={null}>
        <PushLoader />
      </Suspense>
    </div>
  );
}

// Unit 07: hidden when the server has no VAPID keys.
async function PushLoader() {
  await requirePageUser(ROLES, gate);
  const cfg = pushConfig();
  return cfg ? <PushToggle publicKey={cfg.publicKey} /> : null;
}
