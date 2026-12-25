import type { Metadata, Viewport } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import { connection } from "next/server";
import { LanguageProvider } from "@/lib/i18n/LanguageProvider";
import { BRAND_NAME } from "@/lib/brand";
import { PwaRegistrar } from "@/components/pwa/PwaInstallBar";
import "@/styles/tokens.css";
import "@/styles/base.css";
import "@/styles/components.css";
import "@/styles/shells.css";
import "@/styles/pages.css";

// Inter covers the Vietnamese diacritics. Numbers use tabular figures in tables and prices.
const sans = Inter({ variable: "--font-sans", subsets: ["latin", "vietnamese"], display: "swap" });
const mono = Geist_Mono({ variable: "--font-mono", subsets: ["latin"], display: "swap" });

export const metadata: Metadata = {
  title: { default: BRAND_NAME, template: `%s · ${BRAND_NAME}` },
  description: "Hệ thống gom hàng đa đại lý 3 tầng: đối chiếu 3 chiều, niêm phong 2 đầu, Blind Shipping và bảo mật dữ liệu.",
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: "/icons/apple-touch-icon.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: BRAND_NAME,
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#063b40",
};

// Unit 10a (M9): the CSP nonce from src/proxy.ts only reaches scripts rendered for a request. A prerendered static
// shell has no request, so its scripts would carry no nonce and the browser would block them. Every page therefore
// renders per request (connection() here, outside Suspense); `instant = false` allows that empty static shell.
export const instant = false;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  await connection();
  return (
    <html lang="vi" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <PwaRegistrar />
        <LanguageProvider>{children}</LanguageProvider>
      </body>
    </html>
  );
}
