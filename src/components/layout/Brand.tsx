import Link from "next/link";
import { BRAND_NAME } from "@/lib/brand";

/** The lotus mark (owner's pick 13/12/2026). Takes the text colour, so it works on any background. */
export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} fill="currentColor" aria-hidden="true">
      <path d="M32 6C41 19 41 33 32 45C23 33 23 19 32 6Z" />
      <path d="M13 17C24 21 30 32 30.5 45C21 42 14 31 13 17Z" />
      <path d="M51 17C40 21 34 32 33.5 45C43 42 50 31 51 17Z" />
      <path d="M3 32C14 31 24 37 29 47C18 49 8 43 3 32Z" />
      <path d="M61 32C50 31 40 37 35 47C46 49 56 43 61 32Z" />
      <path d="M13 54Q32 61 51 54" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

export function Brand({ href = "/", sub }: { href?: string; sub?: string }) {
  return (
    <Link href={href} className="brand" aria-label={BRAND_NAME}>
      <span className="brand-mark"><BrandMark /></span>
      <span>
        {BRAND_NAME}
        {sub ? <span className="brand-sub">{sub}</span> : null}
      </span>
    </Link>
  );
}
