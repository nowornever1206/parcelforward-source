import type { Metadata } from "next";
import { Suspense } from "react";
import { Badge, Card, CardBody, CardHead, Skeleton } from "@/components/ui";
import { ROLE_VI } from "@/lib/c/labels";
import { listAccounts, listAgencies } from "@/server/c/dashboard";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { AccountControls, AccountForms } from "./AccountForms";

export const metadata: Metadata = { title: "Đại lý & tài khoản" };

export default function AccountsPage() {
  return (
    <div className="stack-lg">
      <h1>Đại lý và tài khoản</h1>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader />
      </Suspense>
    </div>
  );
}

async function Loader() {
  const user = await requirePageUser(["admin", "manager"]);
  const owner = user.role === "admin";
  const db = await getDb();
  const [agencies, accounts] = await Promise.all([owner ? listAgencies(db) : Promise.resolve([]), listAccounts(db, user)]);
  return (
    <>
      <AccountForms owner={owner} agencies={agencies.map((a) => ({ id: a.id, name: `${a.code} · ${a.name}` }))} />
      <div className="grid-2">
        {owner ? (
          <Card>
            <CardHead title={`Đại lý (${agencies.length})`} icon="warehouse" as="h2" />
            <CardBody><ul className="plain-list small stack-sm">{agencies.map((a) => <li key={a.id}><strong>{a.code}</strong> · {a.name}</li>)}</ul></CardBody>
          </Card>
        ) : null}
        <Card>
          <CardHead title={`Tài khoản (${accounts.length})`} icon="users" as="h2" />
          <CardBody>
            <ul className="plain-list small stack-sm">
              {accounts.map((u) => (
                <li key={u.id} className="stack-sm" data-testid={`account-${u.email}`}>
                  <div className="spread" style={{ flexWrap: "wrap" }}>
                    <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{u.name} · <span className="muted">{u.email}</span></span>
                    <span>{u.agencyCode ? `ĐL ${u.agencyCode} · ` : ""}<Badge>{ROLE_VI[u.role] ?? u.role}</Badge>{u.active ? null : <> <Badge tone="danger">Đã khóa</Badge></>}</span>
                  </div>
                  {owner ? <AccountControls id={u.id} name={u.name} active={u.active} self={u.id === user.id} owner={u.role === "admin"} /> : null}
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
