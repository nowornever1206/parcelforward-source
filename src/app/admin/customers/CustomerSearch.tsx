"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { SearchField } from "@/components/ui";

export function CustomerSearch({ initial }: { initial: string }) {
  const router = useRouter();
  const [q, setQ] = useState(initial);
  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        router.push(`/admin/customers${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`);
      }}
      style={{ flex: 1 }}
    >
      <SearchField label="Tìm khách" placeholder="Tên, số điện thoại hoặc email, rồi Enter" value={q} onChange={(e) => setQ(e.target.value)} />
    </form>
  );
}
