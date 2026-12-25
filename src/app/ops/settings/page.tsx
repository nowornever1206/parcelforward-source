import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { consolidationSettings } from "@/server/c/settings";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { SettingsForm } from "./SettingsForm";

export const metadata: Metadata = { title: "Cài đặt gom hàng" };

export default function SettingsPage() {
  return (
    <div className="stack-lg">
      <div>
        <h1>Cài đặt gom hàng</h1>
        <p className="small muted">Lưu xong áp dụng ngay.</p>
      </div>
      <Suspense fallback={<Skeleton height={400} />}>
        <Loader />
      </Suspense>
    </div>
  );
}

async function Loader() {
  const user = await requirePageUser(["admin"]);
  return <SettingsForm settings={await consolidationSettings(await getDb(), user)} />;
}
