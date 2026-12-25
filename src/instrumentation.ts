// Unit 11: on the VPS the server refuses to start with a required variable missing (names only, never values).
// Not during `next build` (the build runs without the env file).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { assertProductionEnv } = await import("./server/envCheck");
  try {
    assertProductionEnv(process.env);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1); // systemd shows the message in `journalctl -u consolidation`
  }
}
