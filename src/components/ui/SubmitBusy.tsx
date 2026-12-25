"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { Button } from "./Button";

// Submit button of a plain form (GET or POST to a URL, which loads a new page): busy from the press until the new
// page arrives (QA 17/12/2026: the order filter gave no sign for as long as the server took).
export function SubmitBusy(props: Omit<ComponentProps<typeof Button>, "type" | "loading">) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const reset = () => setBusy(false); // Back button: the page comes from the browser cache with its old state
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  // Set during the click (React draws it before the browser starts the request; after that it no longer draws), and
  // never disabled: a disabled button would cancel the submit.
  return (
    <Button {...props} type="submit" icon={busy ? undefined : props.icon} aria-busy={busy || undefined}
      onClick={(e) => { if (e.currentTarget.form?.checkValidity() !== false) setBusy(true); }}>
      {busy ? <span className="spinner" aria-hidden="true" /> : null}{props.children}
    </Button>
  );
}
