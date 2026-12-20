// Tests for the local macOS Seatbelt sandbox backend (openspec: acp-sandbox 1.2).
// Run: node --test test/sandbox-local.test.mjs
//
// The exec tests run a real /usr/bin/sandbox-exec (no mocks): "outside read is
// denied" is only evidence if a real kernel denial is observed. The missing-
// Seatbelt and non-darwin failures are injectable, so they hold on any host.
// A no-sandbox control group proves the same probes DO succeed unsandboxed.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";

import {
  LocalSandboxBackend,
  LocalSandboxHandle,
  SANDBOX_EXEC,
  SYSTEM_READ_SUBPATHS,
  SENSITIVE_USER_SUBPATHS,
  buildSeatbeltProfile,
} from "../lib/sandbox-local.js";
import { normalizeSandboxSpec } from "../lib/sandbox-contract.js";

const HAS_SEATBELT = process.platform === "darwin" && existsSync(SANDBOX_EXEC);
const NODE = process.execPath;

/** Skips visibly (not silently) when the machine cannot run Seatbelt at all. */
const seatbeltTest = (name, fn) =>
  test(name, { skip: HAS_SEATBELT ? false : `sandbox-exec unavailable (platform=${process.platform})` }, fn);

// os.tmpdir() on macOS is /var/folders/... whose realpath is /private/var/...:
// the workspace listed in the profile must be the resolved spelling (Seatbelt
// matches resolved paths, and the EPERM in the unresolved spelling is silent).
function makeWorkspace(t) {
  const base = join(tmpdir(), `sbx-local-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const ws = join(base, "ws");
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, "inside.txt"), "inside-data", "utf8");
  writeFileSync(join(base, "outside.txt"), "outside-secret", "utf8");
  t.after(() => { try { rmSync(base, { recursive: true, force: true }); } catch {} });
  return { base, ws };
}

function run(proc) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => { stdout += d; });
    proc.stderr.on("data", (d) => { stderr += d; });
    proc.once("error", reject);
    proc.once("exit", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

async function execInSandbox(ws, script, { env } = {}) {
  const backend = new LocalSandboxBackend();
  const handle = await backend.create(normalizeSandboxSpec({ workspace: { hostPath: ws } }), { sessionId: "t" });
  try {
    return await run(handle.exec([NODE, "-e", script], { env }));
  } finally {
    await handle.destroy();
  }
}

/** The same exec without a sandbox: the control group. */
function execUnsandboxed(ws, script) {
  return run(spawn(NODE, ["-e", script], { cwd: ws, env: { HOME: process.env.HOME } }));
}

// ── Profile generation (pure) ────────────────────────────────────────────────

test("profile starts from deny default with the verbs node needs", () => {
  const p = buildSeatbeltProfile(normalizeSandboxSpec({ workspace: { hostPath: "/ws" } }), { home: "/Users/u" });
  assert.match(p, /^\(version 1\)/);
  assert.match(p, /^\(deny default\)$/m);
  for (const verb of ["(allow process*)", "(allow sysctl*)", "(allow file-read-metadata)", "(allow file-map-executable)", "(deny network*)"]) {
    assert.ok(p.includes(verb), `profile carries ${verb}`);
  }
});

test("profile reads system roots + workspace and writes the workspace", () => {
  const p = buildSeatbeltProfile(normalizeSandboxSpec({ workspace: { hostPath: "/custom/ws" } }), { home: "/Users/u" });
  for (const root of SYSTEM_READ_SUBPATHS) assert.ok(p.includes(`(subpath "${root}")`), `read root ${root}`);
  assert.ok(p.includes('(subpath "/custom/ws")'), "workspace appears in the read block");
  const writeBlock = p.slice(p.indexOf("(allow file-write*"));
  assert.ok(writeBlock.includes('(subpath "/custom/ws")'), "workspace appears in the write block");
});

test("profile carries the sandbox-exec injection prefixes (else every exec dies at dyld)", () => {
  // Regression pin: sandbox-exec loads /tmp/.sboxlib_* and copies the binary
  // under /private/tmp/.sboxcache_*; without these the child aborts at dyld.
  const p = buildSeatbeltProfile(normalizeSandboxSpec({ workspace: { hostPath: "/ws" } }), { home: "" });
  assert.ok(p.includes('regex #"^/private/tmp/\\.sbox"'), "covers /private/tmp/.sbox*");
  assert.ok(p.includes('regex #"^/tmp/\\.sbox"'), "covers the /tmp spelling");
});

test("profile denies every sensitive credential dir under $HOME", () => {
  const p = buildSeatbeltProfile(normalizeSandboxSpec({ workspace: { hostPath: "/ws" } }), { home: "/Users/u" });
  assert.ok(p.includes("(deny file-read*"), "has an explicit deny block");
  for (const sub of SENSITIVE_USER_SUBPATHS) assert.ok(p.includes(`(subpath "/Users/u${sub}")`), `denies ~${sub}`);
});

test("profile lists both spellings of a symlinked workspace path", () => {
  // Seatbelt matches resolved paths; /var/folders vs /private/var/folders is the
  // exact silent-EPERM trap that made every file op fail under os.tmpdir().
  const p = buildSeatbeltProfile(normalizeSandboxSpec({ workspace: { hostPath: "/var/folders/x/ws" } }), {
    home: "",
    workspacePaths: ["/var/folders/x/ws", "/private/var/folders/x/ws"],
  });
  assert.ok(p.includes('(subpath "/var/folders/x/ws")'));
  assert.ok(p.includes('(subpath "/private/var/folders/x/ws")'));
});

// ── create(): fail loud, never silently unsandboxed ──────────────────────────

test("create fails loud on a non-darwin platform", async () => {
  const backend = new LocalSandboxBackend({ platform: "linux" });
  await assert.rejects(
    backend.create(normalizeSandboxSpec({ workspace: { hostPath: tmpdir() } })),
    /requires darwin\/Seatbelt, got platform=linux/,
  );
});

test("create fails loud when sandbox-exec is missing (no unsandboxed fallback)", async () => {
  // Pin the platform: on Linux the platform guard would fire first and hide the
  // sandbox-exec fail-loud path this test exists for.
  const backend = new LocalSandboxBackend({ platform: "darwin", sandboxExec: "/nonexistent/sandbox-exec" });
  await assert.rejects(
    backend.create(normalizeSandboxSpec({ workspace: { hostPath: tmpdir() } })),
    /Seatbelt unavailable.*no unsandboxed fallback/,
  );
});

test("create rejects a workspace that does not exist", async () => {
  // Platform + executable are pinned so the workspace check is what's under test
  // on every runner (Linux CI has no /usr/bin/sandbox-exec; process.execPath exists everywhere).
  const backend = new LocalSandboxBackend({ platform: "darwin", sandboxExec: process.execPath });
  await assert.rejects(
    backend.create(normalizeSandboxSpec({ workspace: { hostPath: "/no/such/workspace/xyz" } })),
    /workspace.hostPath does not exist/,
  );
});

seatbeltTest("create returns a LocalSandboxHandle for a real workspace", async (t) => {
  const { ws } = makeWorkspace(t);
  const handle = await new LocalSandboxBackend().create(normalizeSandboxSpec({ workspace: { hostPath: ws } }));
  try {
    assert.ok(handle instanceof LocalSandboxHandle);
    assert.equal((await handle.status()).state, "unknown", "no process spawned yet");
  } finally {
    await handle.destroy();
  }
});

// ── File face: real kernel denials ────────────────────────────────────────────

seatbeltTest("workspace-inside read and write both succeed", async (t) => {
  const { ws } = makeWorkspace(t);
  const out = join(ws, "written.txt");
  const res = await execInSandbox(ws, `
    const fs = require("fs");
    const read = fs.readFileSync(${JSON.stringify(join(ws, "inside.txt"))}, "utf8");
    fs.writeFileSync(${JSON.stringify(out)}, "written-by-agent");
    console.log("READ", read.trim());
  `);
  assert.equal(res.code, 0, `exit 0, got ${res.code}: ${res.stderr}`);
  assert.match(res.stdout, /READ inside-data/);
  assert.equal(readFileSync(out, "utf8"), "written-by-agent");
});

seatbeltTest("read outside the workspace is denied", async (t) => {
  const { base, ws } = makeWorkspace(t);
  const res = await execInSandbox(ws, `
    try { require("fs").readFileSync(${JSON.stringify(join(base, "outside.txt"))}, "utf8"); console.log("READ-OK"); }
    catch (e) { console.log("DENIED", e.code); }
  `);
  assert.equal(res.code, 0, `probe exits 0: ${res.stderr}`);
  assert.match(res.stdout, /DENIED EPERM/, `outside read must be denied: ${res.stdout}`);
});

seatbeltTest("write outside the workspace is denied", async (t) => {
  const { base, ws } = makeWorkspace(t);
  const res = await execInSandbox(ws, `
    try { require("fs").writeFileSync(${JSON.stringify(join(base, "evil.txt"))}, "x"); console.log("WRITE-OK"); }
    catch (e) { console.log("DENIED", e.code); }
  `);
  assert.equal(res.code, 0, `probe exits 0: ${res.stderr}`);
  assert.match(res.stdout, /DENIED EPERM/, `outside write must be denied: ${res.stdout}`);
  assert.ok(!existsSync(join(base, "evil.txt")), "no file appeared outside the workspace");
});

seatbeltTest("credential directory under $HOME (e.g. ~/.ssh) is denied", async (t) => {
  const { ws } = makeWorkspace(t);
  const res = await execInSandbox(ws, `
    const fs = require("fs");
    try { fs.readdirSync(process.env.HOME + "/.ssh"); console.log("READ-OK"); }
    catch (e) { console.log("DENIED", e.code); }
  `, { env: { HOME: process.env.HOME } });
  assert.equal(res.code, 0, `probe exits 0: ${res.stderr}`);
  assert.match(res.stdout, /DENIED (EPERM|ENOENT)/, `~/.ssh must not be readable: ${res.stdout}`);
});

seatbeltTest("control group: the same outside read succeeds without the sandbox", async (t) => {
  // The spec's 关沙箱对照能红: the denial above only proves discrimination if
  // the identical access works unsandboxed.
  const { base, ws } = makeWorkspace(t);
  const res = await execUnsandboxed(ws, `console.log("READ", require("fs").readFileSync(${JSON.stringify(join(base, "outside.txt"))}, "utf8").trim());`);
  assert.equal(res.code, 0, `unsandboxed probe succeeds: ${res.stderr}`);
  assert.match(res.stdout, /READ outside-secret/, "control reads what the sandbox denies");
});

// ── Network ──────────────────────────────────────────────────────────────────

seatbeltTest("network egress is denied by default", async (t) => {
  const { ws } = makeWorkspace(t);
  const res = await execInSandbox(ws, `
    const s = require("net").connect(80, "1.1.1.1");
    s.on("error", (e) => { console.log("NET-DENIED", e.code); process.exit(0); });
    s.on("connect", () => { console.log("NET-OK"); process.exit(1); });
    setTimeout(() => { console.log("NET-TIMEOUT"); process.exit(2); }, 3000);
  `);
  assert.match(res.stdout, /NET-DENIED EPERM/, `egress must be denied: ${res.stdout}${res.stderr}`);
});

seatbeltTest("control group: the same network attempt is NOT sandbox-denied without the sandbox", async (t) => {
  const { ws } = makeWorkspace(t);
  // Port 9 on loopback refuses; the point is the errno is not EPERM — the
  // sandbox is what turns "reached, refused" into "kernel blocked".
  const res = await execUnsandboxed(ws, `
    const s = require("net").connect(9, "127.0.0.1");
    s.on("error", (e) => { console.log("REACHED", e.code); process.exit(0); });
  `);
  assert.match(res.stdout, /REACHED (ECONNREFUSED|ETIMEDOUT)/, `unsandboxed net path reaches the kernel: ${res.stdout}${res.stderr}`);
});

// ── env whitelist ────────────────────────────────────────────────────────────

seatbeltTest("only spec.env names are forwarded from the host environment", async (t) => {
  const { ws } = makeWorkspace(t);
  // The forwarding source is the *host* process env (process.env), not the
  // per-exec env argument — pin the semantics that credentials stay out.
  process.env.SBX_ALLOWED_PROBE = "yes";
  process.env.SBX_SECRET_PROBE = "leak";
  t.after(() => { delete process.env.SBX_ALLOWED_PROBE; delete process.env.SBX_SECRET_PROBE; });
  const backend = new LocalSandboxBackend();
  const spec = normalizeSandboxSpec({ workspace: { hostPath: ws }, env: ["SBX_ALLOWED_PROBE"] });
  const handle = await backend.create(spec);
  try {
    const res = await run(handle.exec([NODE, "-e", `console.log("A", process.env.SBX_ALLOWED_PROBE ?? "absent", "B", process.env.SBX_SECRET_PROBE ?? "absent")`]));
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /A yes B absent/, `whitelist forwards SBX_ALLOWED_PROBE but drops SBX_SECRET_PROBE: ${res.stdout}`);
  } finally {
    await handle.destroy();
  }
});

// ── Lifecycle ────────────────────────────────────────────────────────────────

seatbeltTest("destroy terminates a running child and status flips to exited", async (t) => {
  const { ws } = makeWorkspace(t);
  const handle = await new LocalSandboxBackend().create(normalizeSandboxSpec({ workspace: { hostPath: ws } }));
  const proc = handle.exec([NODE, "-e", "setInterval(() => {}, 1000)"]);
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  assert.equal((await handle.status()).state, "running");
  await handle.destroy();
  await exited;
  assert.equal((await handle.status()).state, "exited");
});

seatbeltTest("a second sandbox can be created after destroy", async (t) => {
  const { ws } = makeWorkspace(t);
  const backend = new LocalSandboxBackend();
  const spec = normalizeSandboxSpec({ workspace: { hostPath: ws } });
  const first = await backend.create(spec);
  const r1 = await run(first.exec([NODE, "-e", 'console.log("ONE")']));
  assert.match(r1.stdout, /ONE/);
  await first.destroy();
  const second = await backend.create(spec);
  const r2 = await run(second.exec([NODE, "-e", 'console.log("TWO")']));
  assert.match(r2.stdout, /TWO/);
  await second.destroy();
});

seatbeltTest("status reports resource limits and is honest about the network allowlist", async (t) => {
  const { ws } = makeWorkspace(t);
  const backend = new LocalSandboxBackend();
  const plain = await backend.create(normalizeSandboxSpec({ workspace: { hostPath: ws } }));
  try {
    const status = await plain.status();
    assert.equal(status.limits.memoryMb, 2048, "defaults surface in status");
    assert.equal(status.networkAllowlist, "none-requested");
  } finally {
    await plain.destroy();
  }
  const withAllow = await backend.create(normalizeSandboxSpec({ workspace: { hostPath: ws }, network: { allow: ["api.anthropic.com:443"] } }));
  try {
    // Seatbelt cannot express host:port; the backend must say so, not pretend.
    assert.equal((await withAllow.status()).networkAllowlist, "unsupported-on-local");
  } finally {
    await withAllow.destroy();
  }
});
