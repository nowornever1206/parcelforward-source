"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";
import { lookupAction } from "@/app/actions/customer";
import { Alert, Button, Input } from "@/components/ui";
import { useLang } from "@/lib/i18n/LanguageProvider";

// Lookup by order code + the sender's phone number (B-08, B-12). The server throttles by code and
// phone and answers with one neutral message so nobody can learn which codes exist.
export function TrackForm({ initialCode = "" }: { initialCode?: string }) {
  const { t } = useLang();
  const router = useRouter();
  const [code, setCode] = useState(initialCode);
  const [phone, setPhone] = useState("");
  const [errors, setErrors] = useState<{ code?: string; phone?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: { code?: string; phone?: string } = {};
    if (!code.trim()) next.code = t("track.required");
    if (!phone.trim()) next.phone = t("track.required");
    setErrors(next);
    setFailure(null);
    if (next.code || next.phone) return;
    setBusy(true);
    const res = await lookupAction(code, phone);
    if (!res.ok) {
      setBusy(false);
      setFailure(res.error);
      return;
    }
    router.push(`/track/${res.data.code}`);
  }

  return (
    <form onSubmit={submit} className="stack" noValidate>
      {failure ? <Alert tone="danger">{failure}</Alert> : null}
      <Input
        label={t("track.code")}
        placeholder={t("track.codePh")}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        error={errors.code}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        className="mono-input"
        required
      />
      <Input
        label={t("track.phone")}
        placeholder={t("track.phonePh")}
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        error={errors.phone}
        inputMode="tel"
        autoComplete="tel"
        required
      />
      <Button type="submit" block size="lg" icon="search" loading={busy}>{t("track.submit")}</Button>
    </form>
  );
}
