import type { Metadata } from "next";
import { Suspense } from "react";
import { TrackLookup } from "./TrackLookup";
import { CustomerGate } from "@/components/c/CustomerGate";
import { CustomerBar } from "@/components/c/CustomerBar";

export const metadata: Metadata = { title: "Tra cứu đơn hàng" };

export default function TrackPage({ searchParams }: PageProps<"/track">) {
  return (
    <Suspense fallback={<TrackLookup />}>
      <WithCode searchParams={searchParams} />
    </Suspense>
  );
}

async function WithCode({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).code;
  const code = typeof raw === "string" ? raw.slice(0, 20) : "";
  return (
    <CustomerGate page="Tra cứu đơn hàng" next={code ? `/track?code=${encodeURIComponent(code)}` : "/track"}>
      <TrackLookup initialCode={code} top={<CustomerBar active="track" />} />
    </CustomerGate>
  );
}
