"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";
import { findOrderAction } from "@/app/actions/warehouse";
import { Icon } from "@/components/icons/Icon";
import { Alert } from "@/components/ui";

export function WhSearch() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    const res = await findOrderAction(q);
    if (res.ok) router.push(`/wh/orders/${res.data.code}`);
    else setErr(res.error);
  }

  return (
    <form onSubmit={submit} className="stack-sm grow" role="search">
      <div className="search">
        <Icon name="search" size={20} className="icon-left" />
        <input
          className="input input-lg"
          style={{ paddingLeft: 42 }}
          placeholder="Nhập mã đơn, tên hoặc số điện thoại rồi Enter"
          aria-label="Tìm đơn"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setErr(null);
          }}
          autoCapitalize="characters"
          spellCheck={false}
        />
      </div>
      {err ? <Alert tone="danger">{err}</Alert> : null}
    </form>
  );
}
