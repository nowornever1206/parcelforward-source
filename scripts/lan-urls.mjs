// Prints the LAN addresses a phone on the same Wi-Fi can open while `npm run dev:phone` runs.
import { networkInterfaces } from "node:os";

const port = process.env.PORT || "3000";
const urls = Object.values(networkInterfaces())
  .flat()
  .filter((n) => n && n.family === "IPv4" && !n.internal)
  .map((n) => `https://${n.address}:${port}/login`);

console.log("\nMở trên điện thoại (cùng Wi-Fi):");
for (const u of urls.length ? urls : [`https://localhost:${port}/login`]) console.log("  " + u);
console.log("Chrome báo chứng chỉ không an toàn: bấm Nâng cao → Tiếp tục truy cập.\n");
