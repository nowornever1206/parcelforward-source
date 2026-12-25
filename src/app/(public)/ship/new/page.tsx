import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { getSettings } from "@/server/db";
import { listCategories, listCountryOptions } from "@/server/orders";
import { readDb } from "@/server/session";
import { Wizard } from "./Wizard";
import { CustomerGate } from "@/components/c/CustomerGate";

export const metadata: Metadata = { title: "Tạo yêu cầu gửi hàng" };

export default function NewShipmentPage() {
  return (
    <Suspense fallback={<div className="pub-wrap stack"><Skeleton height={36} width={300} /><Skeleton height={360} /></div>}>
      <CustomerGate page="Tạo yêu cầu gửi hàng" next="/ship/new"><Loader /></CustomerGate>
    </Suspense>
  );
}

async function Loader() {
  const db = await readDb();
  const [countries, categories, settings] = await Promise.all([listCountryOptions(db), listCategories(db), getSettings(db)]);
  return <Wizard countries={countries} categories={categories} pricingIsSample={settings.pricing_is_sample === true} />;
}
