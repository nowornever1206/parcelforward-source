"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { Icon } from "@/components/icons/Icon";
import { useLang } from "@/lib/i18n/LanguageProvider";
import { Brand } from "./Brand";

export function LanguageSwitch() {
  const { lang, setLang } = useLang();
  return (
    <div className="lang-switch" role="group" aria-label="Language / Ngôn ngữ">
      <button type="button" aria-pressed={lang === "vi"} onClick={() => setLang("vi")}>VI</button>
      <button type="button" aria-pressed={lang === "en"} onClick={() => setLang("en")}>EN</button>
    </div>
  );
}

// Nav links mark the current page. The pathname is request data on dynamic routes (/track/[code]),
// so the active state streams in inside <Suspense>; the fallback is the same links without it.
function NavLinks({ bottom, pathname }: { bottom?: boolean; pathname: string | null }) {
  const { t } = useLang();
  const cur = (on: boolean) => (on ? ("page" as const) : undefined);
  const isTrack = !!pathname?.startsWith("/track");
  if (!bottom) {
    return (
      <>
        <Link href="/track" aria-current={cur(isTrack)}>{t("nav.track")}</Link>
      </>
    );
  }
  return (
    <>
      <Link href="/" aria-current={cur(pathname === "/")}><Icon name="home" size={22} />{t("nav.home")}</Link>
      <Link href="/track" aria-current={cur(isTrack)}><Icon name="search" size={22} />{t("nav.track")}</Link>
    </>
  );
}

function ActiveNavLinks({ bottom }: { bottom?: boolean }) {
  return <NavLinks bottom={bottom} pathname={usePathname()} />;
}

function Nav({ bottom }: { bottom?: boolean }) {
  return (
    <Suspense fallback={<NavLinks bottom={bottom} pathname={null} />}>
      <ActiveNavLinks bottom={bottom} />
    </Suspense>
  );
}

export function PublicShell({ children }: { children: ReactNode }) {
  const { t } = useLang();

  return (
    <div className="pub">
      <header className="pub-head">
        <div className="pub-head-in">
          <Brand />
          <nav className="pub-nav" aria-label="Main">
            <Nav />
          </nav>
          <div className="pub-tools">
            <LanguageSwitch />
            <Link href="/don-cua-toi" className="btn btn-primary btn-sm">{t("nav.login")}</Link>
          </div>
        </div>
      </header>
      <main className="pub-main" id="main">{children}</main>
      <footer className="pub-foot">
        <div className="pub-foot-in">
          <Brand />
          <div className="small" style={{ maxWidth: 520 }}>
            <p>{t("foot.estimate")}</p>
            <p style={{ opacity: 0.7, marginTop: 6 }}>{t("foot.note")}</p>
          </div>
        </div>
      </footer>
      <nav className="pub-bottom" aria-label="Main">
        <Nav bottom />
      </nav>
    </div>
  );
}
