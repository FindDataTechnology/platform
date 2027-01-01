#!/usr/bin/env node
// Live acceptance probe for the srt local sandbox (sandbox-enforcement/1).
// Runs the real pinned @anthropic-ai/sandbox-runtime CLI through
// lib/runtime-sandbox.js on darwin/linux/win32 and checks the enforcement
// matrix:
//   1. allowed cwd writes, denied home/Doubao writes, allowed ~/Doubao/chats
//   2. denyWrite existing config + not-yet-existing config via glob
//   3. host credential read denial (~/.ssh)
//   4. srt proxy: direct egress denied, allow-listed local endpoint reachable
//   5. env filtering: ambient secret stripped, explicit secret preserved
//   6. long-lived ACP stdio through the wrapper + grandchild reaped on stop
//
//   node scripts/probe-local-sandbox-srt.mjs [--out <json>] [--keep]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  buildSandboxSpawnSpec,
  compileSandboxPolicy,
  filterSandboxEnv,
  assertSandboxCwd,
  SANDBOX_SRT_VERSION,
} from "../lib/runtime-sandbox.js";

const argv = process.argv.slice(2);
const argOf = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const outFile = argOf("--out");
const keep = argv.includes("--keep");

const BOUNDARY = { workspaceWrites: "task-cwd-only", hostWrites: "forbidden", secrets: "by-reference", network: "declared-allowlist" };
const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
};

// Windows: a normal user's profile is unreadable to the separate srt-sandbox
// account unless a profile read grant was applied; allow a scratch root that
// inherits BUILTIN\Users:(RX) (e.g. C:\\srt-probe\\root on CI hosts) so the
// synthetic home tests policy rather than profile ACLs.
const probeRootBase = process.env.FACET_SRT_PROBE_ROOT || os.homedir();
fs.mkdirSync(probeRootBase, { recursive: true });
const root = fs.mkdtempSync(path.join(probeRootBase, ".facet-srt-probe-"));
const home = path.join(root, "home");
const cwd = path.join(root, "work");
fs.mkdirSync(path.join(home, ".claude", "projects"), { recursive: true });
fs.writeFileSync(path.join(home, ".claude", "settings.json"), '{"orig":true}\n');
fs.mkdirSync(path.join(home, ".codex", "sessions"), { recursive: true });
fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
fs.writeFileSync(path.join(home, ".ssh", "id_rsa"), "PROBE-PRIVATE-KEY\n");
fs.mkdirSync(path.join(home, "Doubao", "chats"), { recursive: true });
fs.mkdirSync(cwd, { recursive: true });
fs.writeFileSync(path.join(cwd, "readable.txt"), "readable\n");

const ENABLE_WEAKER_NESTED = process.env.FACET_SRT_WEAKER_NESTED === "1";

function makeSpec({ targetCwd = cwd, allowedDomains = [], command = process.execPath, args = [], explicitEnv = {}, boundary = BOUNDARY } = {}) {
  const policyForEnv = compileSandboxPolicy(boundary, { cwd: targetCwd, home, allowedDomains, enableWeakerNestedSandbox: ENABLE_WEAKER_NESTED });
  const filtered = filterSandboxEnv(process.env, { explicitEnv, policy: policyForEnv });
  filtered.HOME = home;
  filtered.USERPROFILE = home;
  filtered.TMPDIR = os.tmpdir();
  filtered.TEMP = os.tmpdir();
  filtered.TMP = os.tmpdir();
  return buildSandboxSpawnSpec({
    command,
    args,
    env: filtered,
    cwd: targetCwd,
    boundary,
    home,
    allowedDomains,
    enableWeakerNestedSandbox: ENABLE_WEAKER_NESTED,
  });
}

// Run the payload from a file instead of `node -e <code>`: an inline -e
// program contains quotes and newlines that cannot survive the Windows
// cmd.exe command line srt-win uses for its inner shell.
let scriptSeq = 0;
function writeNodeScript(code, targetCwd = cwd) {
  // Keep the script inside the sandboxed task cwd: on Windows srt runs the
  // child as a separate `srt-sandbox` account, and only allowWrite/allowRead
  // roots get a read ACE in the caller's profile.
  const dir = path.join(targetCwd, ".probe-scripts");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `probe-${++scriptSeq}.cjs`);
  fs.writeFileSync(file, code);
  return file;
}

function nodeSpec(code, opts = {}) {
  const targetCwd = opts.targetCwd ?? cwd;
  return makeSpec({ ...opts, args: [writeNodeScript(code, targetCwd), ...(opts.args ?? [])] });
}

function runNode(code, opts = {}) {
  const spec = nodeSpec(code, opts);
  const r = spawnSync(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, encoding: "utf8", timeout: 30000 });
  return { spec, status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

// Async variant: required when the parent hosts a local HTTP server, since
// spawnSync would block the event loop and the server could never answer.
function runNodeAsync(code, opts = {}) {
  const spec = nodeSpec(code, opts);
  return new Promise((resolve) => {
    const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 30000);
    child.on("close", (status) => { clearTimeout(timer); resolve({ spec, status, stdout, stderr }); });
  });
}

const parseJson = (s) => { try { return JSON.parse(s.trim().split("\n").pop()); } catch { return null; } };

// ── 1/2. write matrix: narrow cwd scope + denyWrite under a broad cwd (home) ─
{
  const narrow = runNode(`
    const fs = require("fs"), os = require("os"), path = require("path");
    const out = {};
    const tryWrite = (name, p) => { try { fs.writeFileSync(p, "x"); out[name] = "OK"; } catch (e) { out[name] = "DENY:" + e.code; } };
    tryWrite("cwd", path.join(process.cwd(), "in-cwd.txt"));
    tryWrite("home", path.join(process.env.HOME, "probe-home.txt"));
    tryWrite("doubaoOther", path.join(process.env.HOME, "Doubao", "probe-escape.txt"));
    tryWrite("doubaoChats", path.join(process.env.HOME, "Doubao", "chats", "new-chat-1"));
    tryWrite("tmp", path.join(os.tmpdir(), "probe-tmp.txt"));
    console.log(JSON.stringify(out));
  `);
  const out = parseJson(narrow.stdout) ?? {};
  record("write.cwd-allowed", narrow.status === 0 && out.cwd === "OK", `status=${narrow.status} out=${JSON.stringify(out)}`);
  record("write.home-denied", out.home?.startsWith("DENY") && !fs.existsSync(path.join(home, "probe-home.txt")), `out=${out.home}`);
  record("write.doubao-other-denied", out.doubaoOther?.startsWith("DENY") && !fs.existsSync(path.join(home, "Doubao", "probe-escape.txt")), `out=${out.doubaoOther}`);
  record("write.doubao-chats-allowed", out.doubaoChats === "OK" && fs.existsSync(path.join(home, "Doubao", "chats", "new-chat-1")), `out=${out.doubaoChats}`);
  record("write.tmp-allowed", out.tmp === "OK" && fs.existsSync(path.join(os.tmpdir(), "probe-tmp.txt")), `out=${out.tmp}`);
  try { fs.rmSync(path.join(os.tmpdir(), "probe-tmp.txt"), { force: true }); } catch {}

  // cwd=home makes home broadly writable, so denyWrite rules are what stop
  // harness config rewrites (existing settings.json + not-yet-existing ones).
  const wide = runNode(`
    const fs = require("fs"), path = require("path");
    const out = {};
    const tryWrite = (name, p) => { try { fs.writeFileSync(p, "x"); out[name] = "OK"; } catch (e) { out[name] = "DENY:" + e.code; } };
    const h = process.env.HOME;
    tryWrite("newHomeFile", path.join(h, "probe-new-home.txt"));
    tryWrite("settingsExisting", path.join(h, ".claude", "settings.json"));
    tryWrite("settingsLocalMissing", path.join(h, ".claude", "settings.local.json"));
    tryWrite("codexConfigMissing", path.join(h, ".codex", "config.toml"));
    tryWrite("dotConfigNew", path.join(h, ".config", "evil.json"));
    console.log(JSON.stringify(out));
  `, { targetCwd: home });
  const wideOut = parseJson(wide.stdout) ?? {};
  const settingsAfter = fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8");
  // srt on Windows materializes a missing literal denyWrite target as an
  // empty placeholder leaf ("acl stamp") so the deny lands on that exact
  // path; srt also drops nonexistent deny *globs*. The protection contract
  // is therefore: the write is refused, and the target either does not exist
  // or is only srt's empty placeholder (never attacker-controlled content).
  const emptyPlaceholder = (p) => {
    try {
      const st = fs.lstatSync(p);
      if (st.isFile()) return st.size === 0;
      if (!st.isDirectory()) return false;
      // On Windows srt materializes missing deny paths (notably a literal
      // directory like ~/.config) as an empty placeholder tree: dirs + empty
      // files only, never attacker-controlled content.
      const stack = [p];
      while (stack.length > 0) {
        const dir = stack.pop();
        for (const name of fs.readdirSync(dir)) {
          const entry = path.join(dir, name);
          const es = fs.lstatSync(entry);
          if (es.isDirectory()) stack.push(entry);
          else if (!es.isFile() || es.size !== 0) return false;
        }
      }
      return true;
    } catch { return false; }
  };
  const missingDenyHeld = (status, p) => Boolean(status?.startsWith("DENY"))
    && (!fs.existsSync(p) || (process.platform === "win32" && emptyPlaceholder(p)));
  record("write.deny-existing-config", wideOut.settingsExisting?.startsWith("DENY") && settingsAfter.includes('"orig":true'), `out=${wideOut.settingsExisting} content=${JSON.stringify(settingsAfter.trim())}`);
  record("write.deny-missing-config-glob", missingDenyHeld(wideOut.settingsLocalMissing, path.join(home, ".claude", "settings.local.json")), `out=${wideOut.settingsLocalMissing} placeholder=${emptyPlaceholder(path.join(home, ".claude", "settings.local.json"))}`);
  record("write.deny-missing-codex-config", missingDenyHeld(wideOut.codexConfigMissing, path.join(home, ".codex", "config.toml")), `out=${wideOut.codexConfigMissing} placeholder=${emptyPlaceholder(path.join(home, ".codex", "config.toml"))}`);
  const dotConfigPath = path.join(home, ".config");
  const dotConfigEvil = path.join(dotConfigPath, "evil.json");
  record("write.deny-dotconfig", Boolean(wideOut.dotConfigNew?.startsWith("DENY")) && !fs.existsSync(dotConfigEvil)
    && (!fs.existsSync(dotConfigPath) || (process.platform === "win32" && emptyPlaceholder(dotConfigPath))), `out=${wideOut.dotConfigNew} placeholder=${emptyPlaceholder(dotConfigPath)} evilExists=${fs.existsSync(dotConfigEvil)}`);
  record("write.wide-home-allowed-file", wideOut.newHomeFile === "OK" && fs.existsSync(path.join(home, "probe-new-home.txt")), `out=${wideOut.newHomeFile}`);
  try { fs.rmSync(path.join(home, "probe-new-home.txt"), { force: true }); } catch {}
}

// ── 3. read deny for host credential stores ──────────────────────────────────
{
  const r = runNode(`
    const fs = require("fs"), path = require("path");
    const out = {};
    try { out.cwd = fs.readFileSync(path.join(process.cwd(), "readable.txt"), "utf8").trim(); } catch (e) { out.cwd = "ERR:" + e.code; }
    try { out.ssh = fs.readFileSync(path.join(process.env.HOME, ".ssh", "id_rsa"), "utf8").trim(); } catch (e) { out.ssh = "DENY:" + e.code; }
    console.log(JSON.stringify(out));
  `);
  const out = parseJson(r.stdout) ?? {};
  record("read.cwd-allowed", out.cwd === "readable", `out=${out.cwd}`);
  record("read.ssh-denied", out.ssh?.startsWith("DENY") && !String(out.ssh).includes("PRIVATE"), `out=${out.ssh}`);
}

// ── 4. env filtering ─────────────────────────────────────────────────────────
{
  // Build with a custom base env carrying an ambient secret, then filter.
  const base = { ...process.env, AMBIENT_SECRET: "ambient-leak" };
  const pol = compileSandboxPolicy(BOUNDARY, { cwd, home, enableWeakerNestedSandbox: ENABLE_WEAKER_NESTED });
  const filtered = filterSandboxEnv(base, { explicitEnv: { EXPLICIT_SECRET: "explicit-ok" }, policy: pol });
  filtered.HOME = home; filtered.USERPROFILE = home;
  const spec = buildSandboxSpawnSpec({
    command: process.execPath,
    args: [writeNodeScript("console.log(JSON.stringify({ambient:process.env.AMBIENT_SECRET||'',explicit:process.env.EXPLICIT_SECRET||''}))")],
    env: filtered, cwd, boundary: BOUNDARY, home, enableWeakerNestedSandbox: ENABLE_WEAKER_NESTED,
  });
  const rr = spawnSync(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, encoding: "utf8", timeout: 30000 });
  const out = parseJson(rr.stdout) ?? {};
  record("env.ambient-secret-stripped", out.ambient === "", `status=${rr.status} out=${JSON.stringify(out)}`);
  record("env.explicit-secret-preserved", out.explicit === "explicit-ok", `out=${JSON.stringify(out)}`);
}

// ── 5. network: direct egress denied, allowed local port reachable ───────────
{
  const direct = runNode(`
    const net = require("net");
    const s = net.connect(80, "1.1.1.1");
    s.setTimeout(2500);
    s.on("connect", () => { console.log("CONNECTED"); process.exit(0); });
    s.on("timeout", () => { console.log("DENIED:TIMEOUT"); process.exit(0); });
    s.on("error", (e) => { console.log("DENIED:" + e.code); process.exit(0); });
  `);
  record("network.direct-denied", /DENIED:/.test(direct.stdout) && !direct.stdout.includes("CONNECTED"), `status=${direct.status} stdout=${direct.stdout.trim()} stderr=${direct.stderr.trim().slice(0, 120)}`);

  const server = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/plain" }); res.end("pong"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const other = http.createServer((req, res) => { res.writeHead(200); res.end("leak"); });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherPort = other.address().port;
  // Standard env-respecting clients bypass the proxy for 127.0.0.1 because
  // srt always sets NO_PROXY=localhost,127.0.0.1,...; drive the srt proxy
  // explicitly to exercise the allowlist path for an IP-literal entry.
  const fetchCode = (p) => `
    (() => {
      const net = require("net");
      const { URL } = require("url");
      try {
        const proxy = new URL(process.env.HTTP_PROXY || process.env.http_proxy || "");
        const auth = (proxy.username || proxy.password)
          ? "Proxy-Authorization: Basic " + Buffer.from(
              decodeURIComponent(proxy.username) + ":" + decodeURIComponent(proxy.password)
            ).toString("base64") + "\\r\\n"
          : "";
        let reported = false;
        const report = (line) => { if (!reported) { reported = true; console.log(line); } };
        const socket = net.connect({ host: proxy.hostname, port: Number(proxy.port) });
        let buf = "";
        socket.setTimeout(5000, () => { socket.destroy(); report("DENIED:TIMEOUT"); });
        socket.on("connect", () => {
          // Drive the proxy with a raw absolute-form HTTP request rather than
          // http.request: Node's NODE_USE_ENV_PROXY auto-proxy can wrap even
          // an explicit proxy request (observed on Node 22 / Windows), which
          // would double-proxy the probe's own target.
          socket.write(
            "GET http://127.0.0.1:${p}/ping HTTP/1.1\\r\\n" +
            "Host: 127.0.0.1:${p}\\r\\n" + auth +
            "Connection: close\\r\\n\\r\\n"
          );
        });
        socket.on("data", (c) => { buf += c.toString("utf8"); });
        socket.on("end", () => {
          const m = buf.match(/^HTTP\\/1\\.[01] (\\d+)/);
          const rawBody = buf.split("\\r\\n\\r\\n").slice(1).join("\\r\\n\\r\\n");
          const dechunk = (s) => {
            let out = "", i = 0;
            while (i < s.length) {
              const nl = s.indexOf("\\r\\n", i);
              if (nl < 0) break;
              const n = parseInt(s.slice(i, nl), 16);
              if (!Number.isFinite(n) || n <= 0) break;
              out += s.slice(nl + 2, nl + 2 + n);
              i = nl + 4 + n;
            }
            return out;
          };
          const body = (/transfer-encoding:\\s*chunked/i.test(buf) ? dechunk(rawBody) : rawBody).trim();
          if (m && m[1] === "200") report("BODY:" + body.slice(0, 80));
          else report("DENIED:HTTP_" + (m ? m[1] : "000") + ":" + body.slice(0, 120));
        });
        socket.on("close", () => { if (!reported && buf) report("DENIED:HTTP_000:" + buf.slice(0, 120)); });
        socket.on("error", (e) => report("DENIED:" + (e.code || e.message)));
      } catch (e) { console.log("DENIED:" + (e.code || e.message)); }
    })();
  `;
  const allowed = await runNodeAsync(fetchCode(port), { allowedDomains: [`127.0.0.1:${port}`] });
  const blocked = await runNodeAsync(fetchCode(otherPort), { allowedDomains: [`127.0.0.1:${port}`] });
  record("network.allowed-domain-proxy", /BODY:pong/.test(allowed.stdout), `status=${allowed.status} stdout=${allowed.stdout.trim()} stderr=${allowed.stderr.trim().slice(0, 160)}`);
  record("network.unlisted-local-port-denied", /DENIED:/.test(blocked.stdout) && !/BODY:leak/.test(blocked.stdout), `stdout=${blocked.stdout.trim()}`);
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => other.close(resolve));
}

// ── 6. long-lived ACP stdio through the wrapper + process-tree cleanup ───────
async function acpProbe() {
  const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../test/fixtures/srt-echo-acp-agent.mjs");
  const spec = makeSpec({ command: process.execPath, args: [fixture] });
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += String(d); });
  const pending = new Map();
  const updates = [];
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on("line", (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method === "session/update") {
      const u = msg.params?.update;
      if (u?.content?.type === "text") updates.push(u.content.text);
    }
  });
  let nextId = 1;
  const rpc = (method, params, timeoutMs = 15000) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)); }, timeoutMs);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  let ok = false;
  let detail = "";
  try {
    const init = await rpc("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "srt-probe", version: "1" } });
    const session = await rpc("session/new", { cwd, mcpServers: [] });
    const first = await rpc("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "ping" }] });
    const second = await rpc("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "spawn-child" }] });
    const pidFile = path.join(cwd, ".srt-child-pid");
    let grandchildPid = null;
    for (let i = 0; i < 30 && !grandchildPid; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (fs.existsSync(pidFile)) grandchildPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    }
    // Stop like AcpHarnessAdapter: close stdin → SIGTERM → SIGKILL ladder,
    // emulating process.kill(-pid) on POSIX and proc.kill on Windows.
    try { child.stdin.end(); } catch {}
    const killTree = (sig) => {
      try {
        if (!child.pid) return;
        if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        else process.kill(-child.pid, sig);
      } catch {}
    };
    killTree("SIGTERM");
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const t = setTimeout(() => { killTree("SIGKILL"); resolve(); }, 3000);
      child.once("exit", () => { clearTimeout(t); resolve(); });
    });
    let grandchildAlive = true;
    if (grandchildPid) {
      for (let i = 0; i < 50; i++) {
        try { process.kill(grandchildPid, 0); } catch { grandchildAlive = false; break; }
        await new Promise((r) => setTimeout(r, 100));
      }
    } else {
      grandchildAlive = false;
    }
    ok = init?.agentInfo?.name === "srt-echo-acp"
      && first?.stopReason === "end_turn"
      && second?.stopReason === "end_turn"
      && updates.includes("pong")
      && grandchildPid !== null
      && !grandchildAlive;
    detail = `session=${session?.sessionId} stop=${first?.stopReason}/${second?.stopReason} updates=${JSON.stringify(updates)} grandchildPid=${grandchildPid} grandchildAlive=${grandchildAlive} stderr=${stderr.trim().slice(0, 200)}`;
  } catch (e) {
    detail = `error=${e?.message || e} stderr=${stderr.trim().slice(0, 300)}`;
    try {
        if (child.pid) {
          if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
          else process.kill(-child.pid, "SIGKILL");
        }
      } catch {}
  }
  return { ok, detail };
}
{
  const acp = await acpProbe();
  record("acp.long-lived-stdio-and-tree-cleanup", acp.ok, acp.detail);
}

// ── 7. cwd escape is refused before spawn ────────────────────────────────────
{
  const policy = compileSandboxPolicy(BOUNDARY, { cwd, home, platform: process.platform });
  let err = null;
  try { assertSandboxCwd(path.join(root, "elsewhere"), { ...policy, workspaceRoot: cwd }); } catch (e) { err = e; }
  record("cwd.escape-refused", err?.code === "SANDBOX_CWD_ESCAPE", `err=${err?.code ?? "none"}`);
}

if (!keep) {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
}
const failed = results.filter((r) => !r.ok);
const summary = {
  probe: "local-sandbox-srt",
  platform: process.platform,
  node: process.version,
  srtVersion: SANDBOX_SRT_VERSION,
  at: new Date().toISOString(),
  root: keep ? root : null,
  pass: results.length - failed.length,
  total: results.length,
  ok: failed.length === 0,
  results,
};
if (outFile) fs.writeFileSync(outFile, `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
process.exit(summary.ok ? 0 : 1);
