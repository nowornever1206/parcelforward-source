"use client";

import Link from "next/link";
import { Brand } from "@/components/layout/Brand";
import { LanguageSwitch } from "@/components/layout/PublicShell";
import { POLICY_PATH } from "@/lib/policy";
import { useLang } from "@/lib/i18n/LanguageProvider";
import { LoginForm } from "@/app/login/LoginForm";
import { PwaInstallButton } from "@/components/pwa/PwaInstallBar";

// Staff sign-in (owner decision 13/12/2026): accounts are issued by the owner, so this page has no sign-up and
// nothing for customers; customers sign in with Google on their own pages. Each role lands in its own app (N-11).
export function Entry() {
  const { t } = useLang();
  return (
    <div className="auth-center">
      <div className="auth-form auth-card">
        <div className="spread">
          <Brand href="/login" sub={t("entry.staff")} />
          <LanguageSwitch />
        </div>
        <h1 className="entry-title">{t("entry.welcome")}</h1>
        <LoginForm compact />
        <PwaInstallButton />
        <div className="auth-foot">
          <Link href={POLICY_PATH}>Chính sách xử lý dữ liệu cá nhân</Link>
        </div>
      </div>
    </div>
  );
}
