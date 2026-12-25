// Gentle load ramp against the Docker test stack, through the gate (Caddy). Raises the number of simulated users
// step by step and stops by itself when answers get slow or start failing, so the PC is never pushed past its limit.
//   node docker/load/ramp.mjs <base url> <cookies.json> [stages, e.g. 1,5,10,20,40] [seconds per stage]
// cookies.json: [{ "name": "kho01", "cookie": "pf_session=…", "paths": ["/ops", …] }] (written by docker/load/login.mjs)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [base, file, stagesArg = "1,5,10,20,40", secArg = "20"] = process.argv.slice(2);
const users = JSON.parse(readFileSync(file, "utf8"));
const stages = stagesArg.split(",").map(Number), seconds = Number(secArg);
const STOP_P95_MS = 5000, STOP_ERROR_RATE = 0.2;
const q = (a, p) => a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : 0;

async function one(u, path, out) {
  const t = performance.now();
  try {
    const r = await fetch(base + path, { headers: u.cookie ? { cookie: u.cookie } : {}, redirect: "manual", signal: AbortSignal.timeout(15000) });
    await r.arrayBuffer();
    out.ms.push(performance.now() - t);
    out.codes[r.status] = (out.codes[r.status] ?? 0) + 1;
    if (r.status >= 500 || r.status === 429) out.bad++;
    // A signed-in page that sends us to the sign-in page means the gate dropped the session.
    if (u.cookie && r.status >= 300 && r.status < 400 && /\/login/.test(r.headers.get("location") ?? "")) out.loggedOut++;
  } catch {
    out.ms.push(performance.now() - t); out.bad++; out.codes.fail = (out.codes.fail ?? 0) + 1;
  }
}

const stats = () => {
  try {
    return execFileSync("docker", ["stats", "--no-stream", "--format", "{{.Name}} cpu {{.CPUPerc}} mem {{.MemUsage}}"], { encoding: "utf8" })
      .split("\n").filter((l) => l.startsWith("harmony-test")).map((l) => l.replace("harmony-test-", "").replace(/ \/ .*/, "")).join(" | ");
  } catch { return "(docker stats không đọc được)"; }
};

console.log("người dùng | yêu cầu | mỗi giây | p50 ms | p95 ms | p99 ms | lỗi | bị đẩy ra | mã trả về");
for (const n of stages) {
  const out = { ms: [], codes: {}, bad: 0, loggedOut: 0 };
  const end = Date.now() + seconds * 1000;
  await Promise.all(Array.from({ length: n }, async (_, i) => {
    const u = users[i % users.length];
    for (let k = i; Date.now() < end; k++) {
      await one(u, u.paths[k % u.paths.length], out);
      await new Promise((s) => setTimeout(s, 150 + Math.random() * 200)); // a person, not a flood
    }
  }));
  out.ms.sort((a, b) => a - b);
  const p95 = q(out.ms, 0.95), rate = out.bad / Math.max(1, out.ms.length);
  console.log([n, out.ms.length, (out.ms.length / seconds).toFixed(1), q(out.ms, 0.5).toFixed(0), p95.toFixed(0), q(out.ms, 0.99).toFixed(0), out.bad, out.loggedOut, JSON.stringify(out.codes)].join(" | "));
  console.log("   " + stats());
  if (p95 > STOP_P95_MS || rate > STOP_ERROR_RATE) { console.log(`Dừng ở ${n} người dùng: p95 ${p95.toFixed(0)} ms, tỉ lệ lỗi ${(rate * 100).toFixed(0)}%.`); break; }
}
