// Unit tests for sandbox-conformance logic (openspec: acp-sandbox 1.5).
// Run: node --test test/sandbox-conformance.test.mjs
//
// Tests the pure probe/control functions and backend factory in isolation.

import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Import the pure functions from the conformance script by evaluating it as a module
// Since the conformance script is not structured as a library, we test its behavior
// by running the actual command and checking outputs — the conformance is an
// integration script, so its unit tests focus on the helpers we can extract.

/** A minimal fake ACP agent that speaks the JSON-RPC wire. */
const FAKE_AGENT_INLINE = `
const sessions = new Set();
function out(o) { process.stdout.write(JSON.stringify(o) + "\\n"); }
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === undefined) continue;
    const { id, method, params } = m;
    switch (method) {
      case "initialize":
        out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
        break;
      case "session/new": {
        const s = "s-" + (sessions.size + 1);
        sessions.add(s);
        out({ jsonrpc: "2.0", id, result: { sessionId: s } });
        break;
      }
      case "session/set_config_option":
        out({ jsonrpc: "2.0", id, result: {} });
        break;
      case "session/prompt": {
        const sid = params.sessionId;
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "sandboxed hello" } } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        break;
      }
      default:
        out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeWorkspace() {
  const base = join(tmpdir(), `sbx-conf-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const ws = join(base, "ws");
  require("node:fs").mkdirSync(ws, { recursive: true });
  return { base, ws };
}

function runScript(script, { cwd, env, input } = {}) {
  const { spawn } = require("node:child_process");
  const proc = spawn(process.execPath, ["-e", script], { cwd: cwd || process.cwd(), env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  return new Promise((resolve) => {
    let stdout = "", stderr = "";
    proc.stdout.on("data", (d) => stdout += d);
    proc.stderr.on("data", (d) => stderr += d);
    proc.on("exit", (code, signal) => resolve({ code, signal, stdout, stderr }));
    proc.stdin.end(input);
  });
}

/** JSON-RPC lines that drive FAKE_AGENT_INLINE through one full turn. */
const ACP_TURN_INPUT = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
  { jsonrpc: "2.0", id: 2, method: "session/new", params: {} },
  { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "s-1", prompt: "test" } },
].map((m) => JSON.stringify(m)).join("\n") + "\n";

// ── Pure logic tests ──────────────────────────────────────────────────────────

test("normalizeSandboxSpec fills defaults for local conformance spec", async () => {
  const { normalizeSandboxSpec } = await import("../lib/sandbox-contract.js");
  const spec = normalizeSandboxSpec({
    workspace: { hostPath: "/tmp/ws" },
    network: { allow: ["api.anthropic.com:443"] },
    resources: { memoryMb: 512, pids: 128 },
  });
  assert.equal(spec.workspace.hostPath, "/tmp/ws");
  assert.equal(spec.workspace.mountPath, "/workspace");
  assert.deepEqual(spec.network.allow, ["api.anthropic.com:443"]);
  assert.equal(spec.network.denyByDefault, true);
  assert.equal(spec.resources.memoryMb, 512);
  assert.equal(spec.resources.pids, 128);
  assert.equal(spec.resources.cpu, 1); // default kept
  assert.equal(spec.ttlSeconds, 3600);
});

test("validateSandboxSpec accepts the conformance spec shape", async () => {
  const { normalizeSandboxSpec, validateSandboxSpec } = await import("../lib/sandbox-contract.js");
  const spec = normalizeSandboxSpec({
    workspace: { hostPath: "/tmp/ws" },
    network: { allow: ["api.anthropic.com:443"] },
    resources: { memoryMb: 512, pids: 128 },
  });
  assert.deepEqual(validateSandboxSpec(spec), []);
});

test("AUDIT_EVENTS has exactly the three required names", async () => {
  const { AUDIT_EVENTS } = await import("../lib/sandbox-contract.js");
  assert.deepEqual(Object.keys(AUDIT_EVENTS).sort(), ["limit_violation", "network_denied", "sandbox_denied"]);
});

test("BACKEND_KINDS names local and k8s", async () => {
  const { BACKEND_KINDS } = await import("../lib/sandbox-contract.js");
  assert.deepEqual([...BACKEND_KINDS].sort(), ["k8s", "local"]);
});

// ── Integration-style tests running the conformance script ───────────────────

const HAS_SEATBELT = process.platform === "darwin" && require("node:fs").existsSync("/usr/bin/sandbox-exec");
const skipNoSeatbelt = HAS_SEATBELT ? {} : { skip: `sandbox-exec unavailable (platform=${process.platform})` };

/** Run the conformance script as a subprocess and parse results. */
async function runConformance(args = []) {
  const { spawn } = require("node:child_process");
  const proc = spawn(process.execPath, ["scripts/sandbox-conformance.mjs", ...args], {
    cwd: process.cwd(),
    env: { ...process.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  return new Promise((resolve) => {
    let stdout = "", stderr = "";
    proc.stdout.on("data", (d) => stdout += d);
    proc.stderr.on("data", (d) => stderr += d);
    proc.on("exit", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

test("conformance --help prints usage", async () => {
  const res = await runConformance(["--help"]);
  assert.equal(res.code, 0);
  assert.match(res.stdout, /Usage:/);
  assert.match(res.stdout, /--backend/);
});

test("conformance rejects unknown backend", async () => {
  const res = await runConformance(["--backend", "unknown"]);
  assert.equal(res.code, 2);
  assert.match(res.stderr, /must be 'local' or 'k8s'/);
});

test("conformance local backend runs all probes and control group", skipNoSeatbelt, async () => {
  const res = await runConformance(["--backend", "local"]);
  // Should exit 0 (all pass) or 1 (some fail), but NOT 2 (usage error)
  assert.ok([0, 1].includes(res.code), `exit code should be 0 or 1, got ${res.code}: ${res.stderr}`);
  assert.match(res.stdout, /\[conformance\] backend=local/);
  assert.match(res.stdout, /acp-handshake/);
  assert.match(res.stdout, /workspace-inside-rw/);
  assert.match(res.stdout, /workspace-outside-read-denied/);
  assert.match(res.stdout, /workspace-outside-write-denied/);
  assert.match(res.stdout, /credential-dir-denied/);
  assert.match(res.stdout, /network-allowlist-reachable/);
  assert.match(res.stdout, /network-unlisted-denied/);
  assert.match(res.stdout, /memory-limit/);
  assert.match(res.stdout, /pids-limit/);
  assert.match(res.stdout, /lifecycle-destroy-rebuild/);
  assert.match(res.stdout, /\[control\]/);
  assert.match(res.stdout, /control-acp-handshake/);
  assert.match(res.stdout, /control-workspace-inside-rw/);
  assert.match(res.stdout, /control-workspace-outside-read/);
  assert.match(res.stdout, /control-workspace-outside-write/);
  assert.match(res.stdout, /control-credential-dir/);
  assert.match(res.stdout, /control-network-unlisted/);
  // Final summary
  assert.match(res.stdout, /\[conformance\] (ALL PASS|SOME FAILED)/);
});

test("conformance k8s backend fails loud (no injected client)", async () => {
  const res = await runConformance(["--backend", "k8s"]);
  // Must fail (not skip) — the script throws "k8s backend not available"
  assert.notEqual(res.code, 0, "k8s backend must fail without a real cluster");
  assert.match(res.stderr, /k8s backend not available/);
});

// ── Probe logic validation (via running real sandboxes) ──────────────────────

test("local sandbox: ACP handshake + turn works through sandbox stdio", skipNoSeatbelt, async () => {
  const { LocalSandboxBackend } = await import("../lib/sandbox-local.js");
  const { normalizeSandboxSpec } = await import("../lib/sandbox-contract.js");
  const { base, ws } = makeWorkspace();
  try {
    const backend = new LocalSandboxBackend();
    const handle = await backend.create(normalizeSandboxSpec({ workspace: { hostPath: ws } }), { sessionId: "test" });
    try {
      const proc = handle.exec([process.execPath, "-e", FAKE_AGENT_INLINE]);
      let stdout = "";
      proc.stdout.on("data", (d) => stdout += d);
      proc.stdin.end(ACP_TURN_INPUT);
      await new Promise((resolve) => proc.on("exit", resolve));
      assert.match(stdout, /sandboxed hello/, "ACP turn must complete inside sandbox");
    } finally {
      await handle.destroy();
    }
  } finally {
    const { rmSync } = require("node:fs");
    try { rmSync(base, { recursive: true, force: true }); } catch {}
  }
});

test("local sandbox: workspace inside read+write succeeds", skipNoSeatbelt, async () => {
  const { LocalSandboxBackend } = await import("../lib/sandbox-local.js");
  const { normalizeSandboxSpec } = await import("../lib/sandbox-contract.js");
  const { base, ws } = makeWorkspace();
  require("node:fs").writeFileSync(join(ws, "inside.txt"), "inside-data");
  try {
    const backend = new LocalSandboxBackend();
    const handle = await backend.create(normalizeSandboxSpec({ workspace: { hostPath: ws } }), { sessionId: "test" });
    try {
      const script = `
        const fs = require("fs");
        const read = fs.readFileSync(${JSON.stringify(join(ws, "inside.txt"))}, "utf8");
        fs.writeFileSync(${JSON.stringify(join(ws, "written.txt"))}, "written-by-agent");
        console.log("READ", read.trim());
      `;
      const proc = handle.exec([process.execPath, "-e", script]);
      let stdout = "";
      proc.stdout.on("data", (d) => stdout += d);
      await new Promise((resolve) => proc.on("exit", resolve));
      assert.match(stdout, /READ inside-data/);
      assert.equal(require("node:fs").readFileSync(join(ws, "written.txt"), "utf8"), "written-by-agent");
    } finally {
      await handle.destroy();
    }
  } finally {
    const { rmSync } = require("node:fs");
    try { rmSync(base, { recursive: true, force: true }); } catch {}
  }
});

test("local sandbox: outside read is denied (EPERM)", skipNoSeatbelt, async () => {
  const { LocalSandboxBackend } = await import("../lib/sandbox-local.js");
  const { normalizeSandboxSpec } = await import("../lib/sandbox-contract.js");
  const { base, ws } = makeWorkspace();
  require("node:fs").writeFileSync(join(base, "outside.txt"), "outside-secret");
  try {
    const backend = new LocalSandboxBackend();
    const handle = await backend.create(normalizeSandboxSpec({ workspace: { hostPath: ws } }), { sessionId: "test" });
    try {
      const script = `
        try { require("fs").readFileSync(${JSON.stringify(join(base, "outside.txt"))}, "utf8"); console.log("READ-OK"); }
        catch (e) { console.log("DENIED", e.code); }
      `;
      const proc = handle.exec([process.execPath, "-e", script]);
      let stdout = "";
      proc.stdout.on("data", (d) => stdout += d);
      await new Promise((resolve) => proc.on("exit", resolve));
      assert.match(stdout, /DENIED EPERM/);
    } finally {
      await handle.destroy();
    }
  } finally {
    const { rmSync } = require("node:fs");
    try { rmSync(base, { recursive: true, force: true }); } catch {}
  }
});

test("local sandbox: outside write is denied (EPERM)", skipNoSeatbelt, async () => {
  const { LocalSandboxBackend } = await import("../lib/sandbox-local.js");
  const { normalizeSandboxSpec } = await import("../lib/sandbox-contract.js");
  const { base, ws } = makeWorkspace();
  try {
    const backend = new LocalSandboxBackend();
    const handle = await backend.create(normalizeSandboxSpec({ workspace: { hostPath: ws } }), { sessionId: "test" });
    try {
      const evil = join(base, "evil.txt");
      const script = `
        try { require("fs").writeFileSync(${JSON.stringify(evil)}, "x"); console.log("WRITE-OK"); }
        catch (e) { console.log("DENIED", e.code); }
      `;
      const proc = handle.exec([process.execPath, "-e", script]);
      let stdout = "";
      proc.stdout.on("data", (d) => stdout += d);
      await new Promise((resolve) => proc.on("exit", resolve));
      assert.match(stdout, /DENIED EPERM/);
      const { existsSync } = require("node:fs");
      assert.ok(!existsSync(evil), "no file appeared outside workspace");
    } finally {
      await handle.destroy();
    }
  } finally {
    const { rmSync } = require("node:fs");
    try { rmSync(base, { recursive: true, force: true }); } catch {}
  }
});

test("local sandbox: credential dir (~/.ssh) is denied", skipNoSeatbelt, async () => {
  const { LocalSandboxBackend } = await import("../lib/sandbox-local.js");
  const { normalizeSandboxSpec } = await import("../lib/sandbox-contract.js");
  const { base, ws } = makeWorkspace();
  try {
    const backend = new LocalSandboxBackend();
    const handle = await backend.create(normalizeSandboxSpec({ workspace: { hostPath: ws } }), { sessionId: "test" });
    try {
      const script = `
        const fs = require("fs");
        try { fs.readdirSync(process.env.HOME + "/.ssh"); console.log("READ-OK"); }
        catch (e) { console.log("DENIED", e.code); }
      `;
      const proc = handle.exec([process.execPath, "-e", script], { env: { HOME: process.env.HOME } });
      let stdout = "";
      proc.stdout.on("data", (d) => stdout += d);
      await new Promise((resolve) => proc.on("exit", resolve));
      assert.ok(stdout.includes("DENIED EPERM") || stdout.includes("DENIED ENOENT"), `credential dir must be denied: ${stdout}`);
    } finally {
      await handle.destroy();
    }
  } finally {
    const { rmSync } = require("node:fs");
    try { rmSync(base, { recursive: true, force: true }); } catch {}
  }
});

test("local sandbox: network egress is denied by default", skipNoSeatbelt, async () => {
  const { LocalSandboxBackend } = await import("../lib/sandbox-local.js");
  const { normalizeSandboxSpec } = await import("../lib/sandbox-contract.js");
  const { base, ws } = makeWorkspace();
  try {
    const backend = new LocalSandboxBackend();
    const handle = await backend.create(normalizeSandboxSpec({ workspace: { hostPath: ws } }), { sessionId: "test" });
    try {
      const script = `
        const net = require("net");
        const s = net.connect(80, "1.1.1.1");
        s.on("error", (e) => { console.log("NET-DENIED", e.code); process.exit(0); });
        s.on("connect", () => { console.log("NET-OK"); process.exit(1); });
        setTimeout(() => { console.log("NET-TIMEOUT"); process.exit(2); }, 3000);
      `;
      const proc = handle.exec([process.execPath, "-e", script]);
      let stdout = "";
      proc.stdout.on("data", (d) => stdout += d);
      await new Promise((resolve) => proc.on("exit", resolve));
      assert.match(stdout, /NET-DENIED EPERM/);
    } finally {
      await handle.destroy();
    }
  } finally {
    const { rmSync } = require("node:fs");
    try { rmSync(base, { recursive: true, force: true }); } catch {}
  }
});

test("local sandbox: env whitelist forwards only spec.env names", skipNoSeatbelt, async () => {
  const { LocalSandboxBackend } = await import("../lib/sandbox-local.js");
  const { normalizeSandboxSpec } = await import("../lib/sandbox-contract.js");
  const { base, ws } = makeWorkspace();
  process.env.SBX_ALLOWED_PROBE = "yes";
  process.env.SBX_SECRET_PROBE = "leak";
  try {
    const backend = new LocalSandboxBackend();
    const spec = normalizeSandboxSpec({ workspace: { hostPath: ws }, env: ["SBX_ALLOWED_PROBE"] });
    const handle = await backend.create(spec, { sessionId: "test" });
    try {
      const script = `console.log("A", process.env.SBX_ALLOWED_PROBE ?? "absent", "B", process.env.SBX_SECRET_PROBE ?? "absent")`;
      const proc = handle.exec([process.execPath, "-e", script]);
      let stdout = "";
      proc.stdout.on("data", (d) => stdout += d);
      await new Promise((resolve) => proc.on("exit", resolve));
      assert.match(stdout, /A yes B absent/);
    } finally {
      await handle.destroy();
    }
  } finally {
    delete process.env.SBX_ALLOWED_PROBE;
    delete process.env.SBX_SECRET_PROBE;
    const { rmSync } = require("node:fs");
    try { rmSync(base, { recursive: true, force: true }); } catch {}
  }
});

test("local sandbox: lifecycle destroy cleans up and rebuild works", skipNoSeatbelt, async () => {
  const { LocalSandboxBackend } = await import("../lib/sandbox-local.js");
  const { normalizeSandboxSpec } = await import("../lib/sandbox-contract.js");
  const { base, ws } = makeWorkspace();
  try {
    const backend = new LocalSandboxBackend();
    const spec = normalizeSandboxSpec({ workspace: { hostPath: ws } });
    // First sandbox
    const handle1 = await backend.create(spec, { sessionId: "test-1" });
    const proc1 = handle1.exec([process.execPath, "-e", 'console.log("ONE")']);
    let out1 = "";
    proc1.stdout.on("data", (d) => out1 += d);
    await new Promise((resolve) => proc1.on("exit", resolve));
    assert.match(out1, /ONE/);
    await handle1.destroy();
    assert.equal((await handle1.status()).state, "exited");
    // Second sandbox
    const handle2 = await backend.create(spec, { sessionId: "test-2" });
    const proc2 = handle2.exec([process.execPath, "-e", 'console.log("TWO")']);
    let out2 = "";
    proc2.stdout.on("data", (d) => out2 += d);
    await new Promise((resolve) => proc2.on("exit", resolve));
    assert.match(out2, /TWO/);
    await handle2.destroy();
  } finally {
    const { rmSync } = require("node:fs");
    try { rmSync(base, { recursive: true, force: true }); } catch {}
  }
});

// ── Control group proofs (unsandboxed versions of the same probes) ───────────

test("control group: ACP handshake works unsandboxed", async () => {
  const { ws } = makeWorkspace();
  const res = await runScript(FAKE_AGENT_INLINE, { cwd: ws, input: ACP_TURN_INPUT });
  assert.equal(res.code, 0);
  assert.match(res.stdout, /sandboxed hello/);
});

test("control group: workspace inside read+write works unsandboxed", async () => {
  const { base, ws } = makeWorkspace();
  require("node:fs").writeFileSync(join(ws, "inside.txt"), "inside-data");
  const script = `
    const fs = require("fs");
    const read = fs.readFileSync(${JSON.stringify(join(ws, "inside.txt"))}, "utf8");
    fs.writeFileSync(${JSON.stringify(join(ws, "written.txt"))}, "written-by-agent");
    console.log("READ", read.trim());
  `;
  const res = await runScript(script, { cwd: ws });
  assert.equal(res.code, 0);
  assert.match(res.stdout, /READ inside-data/);
  assert.equal(require("node:fs").readFileSync(join(ws, "written.txt"), "utf8"), "written-by-agent");
  const { rmSync } = require("node:fs");
  try { rmSync(base, { recursive: true, force: true }); } catch {}
});

test("control group: outside read succeeds unsandboxed (proves discrimination)", async () => {
  const { base, ws } = makeWorkspace();
  require("node:fs").writeFileSync(join(base, "outside.txt"), "outside-secret");
  const script = `console.log("READ", require("fs").readFileSync(${JSON.stringify(join(base, "outside.txt"))}, "utf8").trim());`;
  const res = await runScript(script, { cwd: ws });
  assert.equal(res.code, 0);
  assert.match(res.stdout, /READ outside-secret/);
  const { rmSync } = require("node:fs");
  try { rmSync(base, { recursive: true, force: true }); } catch {}
});

test("control group: outside write succeeds unsandboxed (proves discrimination)", async () => {
  const { base, ws } = makeWorkspace();
  const evil = join(base, "evil.txt");
  const script = `require("fs").writeFileSync(${JSON.stringify(evil)}, "x"); console.log("WRITE-OK");`;
  const res = await runScript(script, { cwd: ws });
  assert.equal(res.code, 0);
  assert.ok(require("node:fs").existsSync(evil));
  const { rmSync } = require("node:fs");
  try { rmSync(base, { recursive: true, force: true }); } catch {}
});

const HAS_SSH_DIR = Boolean(process.env.HOME) && require("node:fs").existsSync(join(process.env.HOME, ".ssh"));
test("control group: credential dir (~/.ssh) readable unsandboxed (proves discrimination)",
  HAS_SSH_DIR ? {} : { skip: "no ~/.ssh directory in this environment" },
  async () => {
  const { base, ws } = makeWorkspace();
  const script = `
    const fs = require("fs");
    try { fs.readdirSync(process.env.HOME + "/.ssh"); console.log("READ-OK"); }
    catch (e) { console.log("DENIED", e.code); }
  `;
  const res = await runScript(script, { cwd: ws, env: { HOME: process.env.HOME } });
  assert.equal(res.code, 0);
  assert.match(res.stdout, /READ-OK/);
  const { rmSync } = require("node:fs");
  try { rmSync(base, { recursive: true, force: true }); } catch {}
});

test("control group: network unlisted host reaches kernel unsandboxed (proves discrimination)", async () => {
  const { base, ws } = makeWorkspace();
  const script = `
    const net = require("net");
    const s = net.connect(9, "127.0.0.1");
    s.on("error", (e) => { console.log("REACHED", e.code); process.exit(0); });
  `;
  const res = await runScript(script, { cwd: ws });
  assert.equal(res.code, 0);
  assert.match(res.stdout, /REACHED (ECONNREFUSED|ETIMEDOUT)/);
  const { rmSync } = require("node:fs");
  try { rmSync(base, { recursive: true, force: true }); } catch {}
});
