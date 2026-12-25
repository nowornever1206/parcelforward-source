import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/layout/Brand";
import { Showcase } from "./Showcase";

export const metadata: Metadata = { title: "Thư viện component" };

export default function DesignPage() {
  return (
    <div className="design">
      <header className="design-head">
        <Brand />
        <h1 style={{ fontSize: 18 }}>Thư viện component</h1>
        <Link href="/" className="btn btn-outline btn-sm" style={{ marginLeft: "auto" }}>Về trang chủ</Link>
      </header>
      <main className="design-main" id="main">
        <Showcase />
      </main>
    </div>
  );
}
