"use client";
import type React from "react";

import { Be_Vietnam_Pro } from "next/font/google";
import Link from "next/link";
import { BrandMark } from "@/components/layout/Brand";
import { LanguageSwitch } from "@/components/layout/PublicShell";
import { BRAND_NAME } from "@/lib/brand";
import { useLang } from "@/lib/i18n/LanguageProvider";
import { HeroStage } from "./HeroStage";
import "@/styles/landing.css";

// A face drawn for Vietnamese: light for the hero word, medium for the big section lines.
const display = Be_Vietnam_Pro({ weight: ["300", "400", "500", "600"], subsets: ["latin", "vietnamese"], display: "swap", variable: "--font-lp" });

const CHIP_HREF = ["/tao-don", "/tao-don", "/track", "#cac-buoc"];
const SERVICE_HREF = ["/tao-don", "/tao-don", "/track"];
// Every country we ship to has its flag in public/flags.
const FLAGS = "US AU GB CA JP KR DE FR NZ TW IT ES NL BE CH AT SE NO DK FI IE PT PL CZ HU RO BG EE LV LT LU MX MY PH".split(" ");

/** The picture on a service card: Vietnam's flag, a wall of the flags we ship to, or a route with stops. */
function ServiceArt({ i }: { i: number }) {
  if (i === 0) return (
    <svg className="lp-art-vn" viewBox="0 0 90 60" aria-hidden="true">
      <rect width="90" height="60" rx="6" fill="#da251d" />
      <path d="M45 13l5.2 16h16.8l-13.6 9.9 5.2 16L45 45l-13.6 9.9 5.2-16L23 29h16.8z" fill="#ff0" />
    </svg>
  );
  if (i === 1) return (
    <div className="lp-art-flags" aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element -- tiny local SVG flags */}
      {FLAGS.map((c) => <img key={c} src={`/flags/${c}.svg`} alt="" width={60} height={40} loading="lazy" />)}
    </div>
  );
  return (
    <svg className="lp-art-route" viewBox="0 0 300 60" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
      <path d="M20 30H280" strokeDasharray="1 10" />
      <circle cx="20" cy="30" r="9" fill="currentColor" /><circle cx="150" cy="30" r="9" fill="currentColor" /><circle cx="280" cy="30" r="9" fill="#fff" />
    </svg>
  );
}


type Copy = {
  nav: [string, string, string, string]; create: string; kicker: string; lead: string; createLong: string; track: string;
  chips: string[]; note: [string, string];
  stepsTitle: string; stepsLead: string; steps: [string, string][];
  servicesTitle: string; servicesLead: string; services: [title: string, text: string, cta: string][];
  ctaTitle: string; ctaLead: string; policy: string; terms: string;
};

// The page's own words in both languages (the shared message file is for the app screens).
const COPY: Record<"vi" | "en", Copy> = {
  vi: {
    nav: ["Cách gửi", "Dịch vụ", "Theo dõi đơn", "Đăng nhập"], create: "Tạo đơn",
    kicker: "Gửi hàng trong nước và quốc tế",
    lead: `${BRAND_NAME} nhận hàng tận nơi, đóng gói, niêm phong và giao đến người nhận. Bạn biết giá trước khi gửi và theo dõi được đơn ở từng chặng.`,
    createLong: "Tạo đơn gửi hàng", track: "Theo dõi đơn",
    chips: ["Trong nước", "Quốc tế", "Theo dõi đơn", "5 bước"], note: ["Báo giá trước khi gửi", "34 tỉnh thành · 34 nước"],
    stepsTitle: "Tạo đơn trong 5 bước",
    stepsLead: "Không cần gọi điện hay điền giấy. Bạn khai thông tin một lần trên điện thoại, đại lý kiểm tra và báo giá ngay trên trang đơn của bạn.",
    steps: [["Người gửi", "Tên và số điện thoại của bạn."], ["Nơi đến", "Chọn tỉnh thành hoặc nước nhận."], ["Hàng gửi", "Món hàng, số lượng, cân nặng, ảnh."], ["Người nhận", "Tên, số điện thoại và địa chỉ."], ["Xác nhận", "Xem lại một lượt rồi gửi."]],
    servicesTitle: "Dịch vụ", servicesLead: "Một tài khoản dùng cho mọi đơn, trong nước lẫn quốc tế.",
    services: [
      ["Gửi trong nước", "Gửi giữa 34 tỉnh thành. Xe tới lấy tại nhà hoặc bạn mang hàng tới điểm gửi.", "Tạo đơn"],
      ["Gửi quốc tế", "Gom hàng, đóng thùng và gửi tới 34 nước. Địa chỉ và mã bưu chính được kiểm tra ngay khi bạn khai.", "Tạo đơn"],
      ["Theo dõi đơn", "Mỗi lần hàng đổi tay đều được ghi nhận. Bạn xem hành trình của đơn bất cứ lúc nào.", "Theo dõi"],
    ],
    ctaTitle: "Gửi đơn đầu tiên hôm nay", ctaLead: "Đăng nhập bằng Google và tạo đơn trong vài phút.",
    policy: "Chính sách dữ liệu", terms: "Điều khoản dịch vụ",
  },
  en: {
    nav: ["How it works", "Services", "Track an order", "Sign in"], create: "New order",
    kicker: "Shipping across Vietnam and abroad",
    lead: `${BRAND_NAME} collects your parcels, packs and seals them, and delivers to the receiver. You see the price before you ship and can follow the order at every stage.`,
    createLong: "Create an order", track: "Track an order",
    chips: ["Domestic", "International", "Tracking", "5 steps"], note: ["A quote before you ship", "34 provinces · 34 countries"],
    stepsTitle: "An order in 5 steps",
    stepsLead: "No phone calls, no paper forms. Enter the details once on your phone; the agency checks them and sends the quote to your order page.",
    steps: [["Sender", "Your name and phone number."], ["Destination", "Pick a province or a country."], ["Goods", "Items, quantity, weight, photos."], ["Receiver", "Name, phone number and address."], ["Confirm", "Review once, then send."]],
    servicesTitle: "Services", servicesLead: "One account for every order, domestic and international.",
    services: [
      ["Domestic", "Ship between 34 provinces. We collect at your door, or you drop off at an agency.", "New order"],
      ["International", "We consolidate, box and ship to 34 countries. Addresses and postcodes are checked as you type.", "New order"],
      ["Tracking", "Every handover is recorded. See where your order is at any time.", "Track"],
    ],
    ctaTitle: "Send your first order today", ctaLead: "Sign in with Google and create an order in minutes.",
    policy: "Data policy", terms: "Terms of service",
  },
};

/** Customer home page (owner's references 13/12/2026): a dark studio hero with the brand word, then big-type
 *  sections as you scroll. For customers only; staff sign in at /login. */
export function Landing() {
  const { lang } = useLang();
  const t = COPY[lang];
  return (
    <div className={`lp ${display.variable}`}>
      <header className="lp-nav">
        <Link href="/" className="lp-logo"><span className="brand-mark"><BrandMark /></span><span>{BRAND_NAME}</span></Link>
        <nav className="lp-nav-links" aria-label="Main">
          <a href="#cac-buoc">{t.nav[0]}</a>
          <a href="#dich-vu">{t.nav[1]}</a>
          <Link href="/track">{t.nav[2]}</Link>
          <Link href="/don-cua-toi">{t.nav[3]}</Link>
        </nav>
        <div className="lp-nav-tools">
          <LanguageSwitch />
          <Link href="/tao-don" className="lp-pill lp-pill-solid" style={{ paddingRight: 18 }}>{t.create}</Link>
        </div>
      </header>

      <main id="main">
        <section className="lp-hero">
          <HeroStage />
          <div className="lp-hero-text">
            <h1>
              <span className="sr-only">{BRAND_NAME}</span>
              {/* Each letter rises in on load, then a navy-to-amber light passes through the word. */}
              <span className="lp-word" aria-hidden="true">
                {[...BRAND_NAME].map((ch, i) => <span key={i} style={{ "--i": i } as React.CSSProperties}>{ch}</span>)}
              </span>
              <span className="lp-kicker">{t.kicker}</span>
            </h1>
            <Link href="/tao-don" className="lp-pill lp-pill-solid">{t.createLong}<i aria-hidden="true">→</i></Link>
          </div>
          <p className="lp-hero-lead">{t.lead}</p>
          <div className="lp-hero-note" aria-hidden="true"><strong>{t.note[0]}</strong><span>{t.note[1]}</span></div>
          <ul className="lp-chips">
            {t.chips.map((c, i) => <li key={c}><Link href={CHIP_HREF[i]} className="lp-pill">{c}</Link></li>)}
          </ul>
        </section>

        <section className="lp-section lp-process" id="cac-buoc" aria-labelledby="lp-steps-h">
          <div className="lp-process-head">
            <h2 id="lp-steps-h">{t.stepsTitle}</h2>
            <p>{t.stepsLead}</p>
          </div>
          <ol className="lp-steps">
            <li className="lp-line" aria-hidden="true"><span className="lp-line-fill" /></li>
            {t.steps.map(([title, text], i) => (
              <li key={title} className="lp-step">
                <span className="lp-step-n" aria-hidden="true">{i + 1}</span>
                <strong>{title}</strong>
                <span>{text}</span>
              </li>
            ))}
          </ol>
        </section>

        <section className="lp-section lp-split lp-reveal" id="dich-vu" aria-labelledby="lp-services-h">
          <h2 id="lp-services-h">{t.servicesTitle}</h2>
          <p>{t.servicesLead}</p>
          <ul className="lp-cards">
            {t.services.map(([title, text, cta], i) => (
              <li key={title}>
                <ServiceArt i={i} />
                <div>
                  <h3>{title}</h3>
                  <p>{text}</p>
                  <Link href={SERVICE_HREF[i]} className="lp-link">{cta} →</Link>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="lp-cta lp-reveal" aria-labelledby="lp-cta-h">
          <h2 id="lp-cta-h">{t.ctaTitle}</h2>
          <p>{t.ctaLead}</p>
          <Link href="/tao-don" className="lp-pill lp-pill-solid">{t.createLong}<i aria-hidden="true">→</i></Link>
        </section>
      </main>

      <footer className="lp-footer">
        <span>© {BRAND_NAME}</span>
        <Link href="/chinh-sach-du-lieu">{t.policy}</Link>
        <Link href="/dieu-khoan-dich-vu">{t.terms}</Link>
      </footer>
    </div>
  );
}
