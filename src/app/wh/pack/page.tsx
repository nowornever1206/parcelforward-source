import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { getDb, getSettings, num } from "@/server/db";
import { requireLegacyWarehousePage } from "@/server/session";
import { PackStation } from "./PackStation";

export const metadata: Metadata = { title: "Bàn đóng gói" };

export default function PackPage() {
  return (
    <Suspense fallback={<Skeleton height={420} />}>
      <Loader />
    </Suspense>
  );
}

async function Loader() {
  const user = await requireLegacyWarehousePage();
  const s = await getSettings(await getDb());
  return <PackStation staffName={user.name} maxVideoSeconds={num(s, "max_video_seconds")} />;
}
