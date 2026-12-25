import { Skeleton } from "@/components/ui";

// Shown at once when moving between /ops screens, while the next one loads (QA 17/12/2026: on a slow line the
// screen stood still for over half a second after a tap, with no sign anything was happening).
export default function Loading() {
  return (
    <div className="stack" role="status" aria-busy="true">
      <span className="sr-only">Đang tải…</span>
      <Skeleton height={36} width={240} />
      <Skeleton height={240} />
    </div>
  );
}
