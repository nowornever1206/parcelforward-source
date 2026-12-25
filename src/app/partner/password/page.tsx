import type { Metadata } from "next";
import { Suspense } from "react";
import { PasswordForm } from "@/app/ops/password/PasswordForm";
import { SessionsLoader, TwoStepLoader } from "@/app/ops/password/Loaders";
import { Skeleton } from "@/components/ui";
import { requirePageUser } from "@/server/session";

export const metadata: Metadata = { title: "Đổi mật khẩu" };

// Unit 10a: partners must turn on two-step sign-in too; until then this is the only page they reach.
export default function PartnerPasswordPage() {
  return (
    <div className="stack-lg" style={{ maxWidth: 480 }}>
      <h1>Đổi mật khẩu</h1>
      <Suspense fallback={<Skeleton height={240} />}>
        <TwoStepLoader roles={["partner"]} />
        <Gate />
        <SessionsLoader roles={["partner"]} />
      </Suspense>
    </div>
  );
}

async function Gate() {
  await requirePageUser(["partner"], { totpSetup: true });
  return <PasswordForm />;
}
