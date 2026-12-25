"use client";

import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { Button } from "./Button";

// A confirmation dialog built on the native <dialog> element: focus is trapped, Escape closes it,
// and the page behind is inert, all provided by the browser.
export function Modal({
  open,
  onClose,
  title,
  children,
  confirmLabel,
  cancelLabel = "Hủy",
  onConfirm,
  danger,
  confirmDisabled,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm?: () => void;
  danger?: boolean;
  confirmDisabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="modal-head">
        <h2 id={titleId}>{title}</h2>
        <Button variant="ghost" size="sm" icon="x" onClick={onClose} aria-label="Đóng" />
      </div>
      <div className="modal-body">{children}</div>
      <div className="modal-foot">
        <Button variant="outline" onClick={onClose}>{cancelLabel}</Button>
        {confirmLabel ? (
          <Button variant={danger ? "danger" : "primary"} onClick={onConfirm} disabled={confirmDisabled}>
            {confirmLabel}
          </Button>
        ) : null}
      </div>
    </dialog>
  );
}
