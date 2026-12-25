import type { Metadata } from "next";
import { Entry } from "@/components/entry/Entry";

export const metadata: Metadata = { title: "Đăng nhập nhân viên", robots: { index: false } };

// Sign-in for staff, drivers, managers and the owner (N-11). Customers never come here.
export default function LoginPage() {
  return <Entry />;
}
