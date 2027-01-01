#!/usr/bin/env node
// macOS srt launcher for harnesses whose HTTP stack ignores the srt allowlist
// proxy (doubao CLI 2.41.1 / AhaNet: measured 2027-01-01, it opens direct TLS
// sockets to www.doubao.com and refuses its own control-plane preflight under
// srt's loopback-only Seatbelt profile). We still run the child inside the
// pinned @anthropic-ai/sandbox-runtime Seatbelt profile for filesystem/read/
// write isolation, but initialize srt without network.allowedDomains so the
// profile keeps outbound network instead of restricting it to the local proxy.
//
// srt 0.0.84's unrestricted-network profile emits `(allow network*)` but no
// `system-socket (AF_UNIX)` entitlement; doubao's own per-user IPC socket then
// fails with EPERM. Add only that missing AF_UNIX socket entitlement to the
// generated profile. Everything else is still produced by srt.
//
// Usage: node srt-fs-only-launcher.mjs --settings <path> -- <command> [args...]
import fs from "node:fs";
import { spawn } from "node:child_process";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const head = sep >= 0 ? argv.slice(0, sep) : [];
const cmdArgs = sep >= 0 ? argv.slice(sep + 1) : argv;
let settingsPath;
for (let i = 0; i < head.length; i++) {
  if (head[i] === "--settings") settingsPath = head[++i];
}
if (!settingsPath || cmdArgs.length === 0) {
  console.error("srt-fs-only-launcher: expected --settings <path> -- <command> [args...]");
  process.exit(2);
}
const cfg = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
if (!cfg?.network) {
  console.error("srt-fs-only-launcher: settings has no network block");
  process.exit(2);
}
delete cfg.network.allowedDomains;
await SandboxManager.initialize(cfg);
const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
let wrapped = await SandboxManager.wrapWithSandbox(cmdArgs.map(shq).join(" "));
if (!wrapped.includes("(allow network*)")) {
  console.error("srt-fs-only-launcher: srt did not generate an unrestricted network profile");
  await SandboxManager.cleanupAfterCommand?.();
  process.exit(2);
}
wrapped = wrapped.replace(
  "(allow network*)",
  "(allow network*)(allow system-socket (socket-domain AF_UNIX))",
);
const child = spawn(wrapped, {
  shell: true,
  stdio: "inherit",
  cwd: process.cwd(),
  env: process.env,
});
let stopping = false;
const forward = (signal) => {
  stopping = true;
  try {
    child.kill(signal);
  } catch {}
};
process.once("SIGTERM", () => forward("SIGTERM"));
process.once("SIGINT", () => forward("SIGINT"));
child.on("error", (e) => {
  console.error(`srt-fs-only-launcher: spawn failed: ${e.message}`);
  process.exit(1);
});
child.on("exit", async (code, signal) => {
  try {
    await SandboxManager.cleanupAfterCommand?.();
  } catch {}
  if (stopping && !signal) process.exit(0);
  process.exit(code ?? (signal ? 1 : 0));
});
