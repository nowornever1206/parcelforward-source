"use client";

import { useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { Icon, type IconName } from "@/components/icons/Icon";

export type TabItem = { id: string; label: string; icon?: IconName; content: ReactNode };

// Accessible tabs: arrow keys move between tabs, Home/End jump to the ends.
export function Tabs({ items, initial, label }: { items: TabItem[]; initial?: string; label: string }) {
  const [active, setActive] = useState(initial ?? items[0]?.id);
  const base = useId();
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  function onKey(e: KeyboardEvent, index: number) {
    let next = index;
    if (e.key === "ArrowRight") next = (index + 1) % items.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else return;
    e.preventDefault();
    const id = items[next].id;
    setActive(id);
    refs.current[id]?.focus();
  }

  const current = items.find((i) => i.id === active) ?? items[0];

  return (
    <div>
      <div className="tabs" role="tablist" aria-label={label}>
        {items.map((it, i) => (
          <button
            key={it.id}
            ref={(el) => {
              refs.current[it.id] = el;
            }}
            id={`${base}-tab-${it.id}`}
            role="tab"
            type="button"
            className="tab"
            aria-selected={it.id === active}
            aria-controls={`${base}-panel-${it.id}`}
            tabIndex={it.id === active ? 0 : -1}
            onClick={() => setActive(it.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {it.icon ? <Icon name={it.icon} size={16} /> : null}
            {it.label}
          </button>
        ))}
      </div>
      <div
        className="tab-panel"
        role="tabpanel"
        id={`${base}-panel-${current.id}`}
        aria-labelledby={`${base}-tab-${current.id}`}
        tabIndex={0}
      >
        {current.content}
      </div>
    </div>
  );
}
