import type { Metadata } from "next";
import { Suspense } from "react";
import { requirePageUser } from "@/server/session";
import { StepUpForm } from "./StepUpForm";

export const metadata: Metadata = { title: "Xác nhận mã 2 bước" };

// Unit 10a (H3): downloads (report, statement) land here when the session has no fresh two-step code. After the
// code the browser goes on to the download. Only our own export or /ops paths are followed.
function safeNext(raw: string | undefined): string {
  const v = String(raw ?? "");
  return /^\/(api\/c-report|ops)(\/|\?|$)/.test(v) && !v.includes("//") && !v.includes("\\") ? v : "/ops";
}

export default function StepUpPage({ searchParams }: PageProps<"/ops/stepup">) {
  return (
    <div className="stack-lg" style={{ maxWidth: 420 }}>
      <h1>Xác nhận mã 2 bước</h1>
      <Suspense fallback={null}>
        <Gate searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Gate({ searchParams }: { searchParams: PageProps<"/ops/stepup">["searchParams"] }) {
  await requirePageUser(["admin", "manager"]);
  const next = (await searchParams).next;
  return <StepUpForm next={safeNext(Array.isArray(next) ? next[0] : next)} />;
}
