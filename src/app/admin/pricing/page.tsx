import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { listCountriesAdmin } from "@/server/admin";
import { getDb, getSettings, num } from "@/server/db";
import { listCategories } from "@/server/orders";
import { requirePageUser } from "@/server/session";
import { PricingManager } from "./PricingManager";

export const metadata: Metadata = { title: "Giá cước" };

export default function PricingPage() {
  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Giá cước &amp; danh mục</h1>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={360} />}>
        <Loader />
      </Suspense>
    </div>
  );
}

async function Loader() {
  await requirePageUser(["admin"]);
  const db = await getDb();
  const [countries, categories, s] = await Promise.all([listCountriesAdmin(db), listCategories(db, true), getSettings(db)]);
  const rules = { divisor: num(s, "volumetric_divisor"), packagingFeeVnd: num(s, "packaging_fee_vnd"), confirmThresholdVnd: num(s, "confirm_threshold_vnd") };
  return <PricingManager countries={countries} categories={categories} rules={rules} pricingIsSample={s.pricing_is_sample === true} />;
}
