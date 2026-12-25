"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Icon } from "@/components/icons/Icon";

type DeferredPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function subscribeStandalone(cb: () => void) {
  const mql = window.matchMedia?.("(display-mode: standalone)");
  mql?.addEventListener?.("change", cb);
  return () => mql?.removeEventListener?.("change", cb);
}
function isStandalone(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(display-mode: standalone)").matches);
}

// Registers the PWA Service Worker (/sw.js) and offers a clean 1-tap "Cài App" button
// when the browser supports install (Chrome/Edge/Android).
export function PwaRegistrar() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);
  return null;
}

export function PwaInstallButton() {
  const standalone = useSyncExternalStore(subscribeStandalone, isStandalone, () => false);
  const [deferred, setDeferred] = useState<DeferredPrompt | null>(null);
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as DeferredPrompt);
    };
    const onInstalled = () => {
      setAccepted(true);
      setDeferred(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (standalone || accepted || !deferred) return null;

  async function install() {
    if (!deferred) return;
    await deferred.prompt();
    const choice = await deferred.userChoice;
    if (choice.outcome === "accepted") setAccepted(true);
    setDeferred(null);
  }

  return (
    <button type="button" className="btn btn-secondary btn-block" onClick={() => void install()}>
      <Icon name="box" size={18} />
      Cài đặt App Harmony lên máy
    </button>
  );
}
