import type { ReactNode } from "react";

// Unit 12: the screen's main action. Phones: fixed at the bottom (above the bottom navigation when there is one),
// in reach of the thumb; the spacer keeps the end of the page from hiding under it. Desktop: normal flow.
export function ActionBar({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="action-bar">{children}</div>
      <div className="action-bar-spacer" aria-hidden="true" />
    </>
  );
}
