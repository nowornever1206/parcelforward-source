import { Alert } from "@/components/ui";
import { getDb } from "@/server/db";
import { TOTP_ROLES } from "@/server/auth";
import type { Role } from "@/server/audit";
import { listSessions, totpStatus } from "@/server/c/twostep";
import { requirePageUser, staffToken } from "@/server/session";
import { Sessions } from "./Sessions";
import { TwoStep } from "./TwoStep";

// Unit 10a: shared by /ops/password and /partner/password. They run for an account that still has to turn
// two-step sign-in on (totpSetup), which is why only these cards may.
const gate = { totpSetup: true } as const;

export async function TwoStepLoader({ roles }: { roles: Role[] }) {
  const user = await requirePageUser(roles, gate);
  if (!TOTP_ROLES.includes(user.role)) return null;
  const s = await totpStatus(await getDb(), user);
  return (
    <>
      {s.enabled ? null : <Alert tone="warning">Tài khoản bắt buộc bật xác thực 2 bước để dùng trang khác.</Alert>}
      <TwoStep enabled={s.enabled} />
    </>
  );
}

export async function SessionsLoader({ roles }: { roles: Role[] }) {
  const user = await requirePageUser(roles, gate);
  return <Sessions rows={await listSessions(await getDb(), user, await staffToken())} />;
}
