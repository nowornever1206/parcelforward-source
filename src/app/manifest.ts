import type { MetadataRoute } from "next";
import { BRAND_NAME } from "@/lib/brand";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${BRAND_NAME} — Gom hàng đa đại lý 3 tầng`,
    short_name: BRAND_NAME,
    description: "Hệ thống gom hàng, kiểm đếm đối chiếu 3 chiều, niêm phong 2 đầu và Blind Shipping.",
    start_url: "/login",
    display: "standalone",
    orientation: "portrait-primary",
    background_color: "#063b40",
    theme_color: "#063b40",
    lang: "vi",
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
  };
}
