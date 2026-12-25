import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { listAllRoutes } from "@/server/c/routes";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { RoutesManager } from "./RoutesManager";

export const metadata: Metadata = { title: "Tuyến và giá gom" };

export default function RoutesPage() {
  return (
    <div className="stack-lg">
      <div>
        <h1>Tuyến và giá gom</h1>
        <p className="small muted">Cước thùng = cân × giá/kg, ghi lúc lên xe.</p>
      </div>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader />
      </Suspense>
    </div>
  );
}

async function Loader() {
  const user = await requirePageUser(["admin"]);
  return <RoutesManager routes={await listAllRoutes(await getDb(), user)} />;
}
