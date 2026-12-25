import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { getDb, getSettings } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { SettingsForm } from "./SettingsForm";

export const metadata: Metadata = { title: "Cài đặt" };

export default function SettingsPage() {
  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Cài đặt &amp; thông tin kho</h1>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={400} />}>
        <Loader />
      </Suspense>
    </div>
  );
}

async function Loader() {
  await requirePageUser(["admin"]);
  const s = await getSettings(await getDb());
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(s)) values[k] = typeof v === "string" ? v : String(v);
  return <SettingsForm initial={values} />;
}
