// harden-acp-runtime-boundary: the boundary is only real if the policy says so
// and the spawn actually carries it. These are pure-policy assertions (no model,
// no network) against the srt settings + spawn argv; live behaviour is proven
// by scripts/probe-acp-boundary-closure.mjs and
// scripts/probe-local-sandbox-srt.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  compileSandboxPolicy,
  buildSandboxSpawnSpec,
  allowedDomainForUrl,
  allowedDomainsFromValue,
  resolveSrtCliPath,
  srtOsSandboxAvailable,
} from "../lib/runtime-sandbox.js";
import { acpLandingFor, assertContextLanding } from "../agent-runner/compose-acp.js";

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const world = () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sbx-home-"));
  fs.mkdirSync(path.join(home, ".claude", "projects"), { recursive: true });
  fs.mkdirSync(path.join(home, ".claude", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), "{}");
  fs.mkdirSync(path.join(home, ".config"), { recursive: true });
  fs.mkdirSync(path.join(home, ".codex", "sessions"), { recursive: true });
  fs.writeFileSync(path.join(home, ".codex", "config.toml"), "");
  fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
  fs.writeFileSync(path.join(home, ".ssh", "id_rsa"), "PRIVATE");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "sbx-cwd-"));
  return { home: real(home), cwd: real(cwd) };
};

const boundary = { workspaceWrites: "task-cwd-only", hostWrites: "forbidden", secrets: "by-reference" };
const settingsOf = (policy) => JSON.parse(policy.osSandbox.profile);

test("write roots grant only runtime state, never the harness config tree", () => {
  const { home, cwd } = world();
  const policy = compileSandboxPolicy(boundary, { cwd, home, platform: process.platform, linuxDependenciesAvailable: true });
  assert.ok(policy.writeRoots.includes(path.join(home, ".claude", "projects")), "session log dir must be writable");
  assert.ok(policy.writeRoots.includes(path.join(home, ".codex", "sessions")), "codex sessions dir must be writable");
  assert.ok(!policy.writeRoots.includes(path.join(home, ".claude")), "~/.claude as a whole must NOT be writable");
  assert.ok(!policy.writeRoots.includes(path.join(home, ".codex")), "~/.codex as a whole must NOT be writable");
  assert.ok(!policy.writeRoots.includes(path.join(home, ".config")), "~/.config must NOT be writable");
  assert.ok(!policy.writeRoots.includes(path.join(home, "Doubao")), "the user workspace must NOT be writable");
});

test("srt settings carry explicit denyWrite + denyRead and glob rules for future files", () => {
  const { home, cwd } = world();
  const policy = compileSandboxPolicy(boundary, {
    cwd, home, platform: process.platform, allowedDomains: ["api.example.com:443"], linuxDependenciesAvailable: true,
  });
  assert.equal(policy.osSandbox.engine, "srt");
  assert.equal(policy.osSandbox.version, "0.0.84");
  assert.equal(policy.osSandbox.backend, `${process.platform}:srt`);
  assert.equal(policy.osSandbox.available, true);
  const settings = settingsOf(policy);
  assert.ok(policy.writeDenies.some((d) => d.endsWith("/.claude/settings.json")));
  assert.ok(policy.writeDenies.some((d) => d.endsWith("/.codex/config.toml")));
  assert.ok(policy.writeDenies.some((d) => d.endsWith("/.config")));
  assert.ok(settings.filesystem.denyWrite.some((d) => d.endsWith("/.claude/settings.json")));
  assert.ok(settings.filesystem.denyWrite.some((d) => d.endsWith("/.claude/settings.json*")), "glob must cover a not-yet-existing file");
  assert.ok(settings.filesystem.denyWrite.some((d) => d.endsWith("/.codex/config.toml")));
  assert.ok(settings.filesystem.denyRead.some((d) => d.endsWith("/.ssh")), "host credential stores are read-denied");
  assert.deepEqual(settings.network.allowedDomains, ["api.example.com:443"]);
  assert.equal(policy.network.enforced, true);
  assert.equal(policy.reads.enforced, true);
});

test("doubao 自己的会话库 ~/Doubao/chats 进入 allowWrite，~/Doubao 其余仍然禁写", () => {
  const { home, cwd } = world();
  const policy = compileSandboxPolicy(boundary, { cwd, home, platform: process.platform, linuxDependenciesAvailable: true });
  const chats = path.join(home, "Doubao", "chats");
  const doubao = path.join(home, "Doubao");
  assert.deepEqual(policy.writeReAllows, [chats], "只开 chats 这一个子目录");
  assert.ok(!policy.writeRoots.includes(doubao), "整棵 ~/Doubao 不在写根里");
  assert.ok(policy.effectiveWriteRoots.includes(chats), "chats 是 allowWrite 的一部分");
  assert.ok(!policy.effectiveWriteRoots.includes(doubao), "~/.Doubao 本身不在 allowWrite");
  const settings = settingsOf(policy);
  assert.ok(settings.filesystem.allowWrite.includes(chats));
  // srt denyWrite always wins, so the ancestor deny must be dropped; allow-only
  // semantics keep the rest of ~/Doubao unwritable because it is not listed.
  assert.ok(!settings.filesystem.denyWrite.includes(doubao));
  assert.ok(!settings.filesystem.denyWrite.some((d) => d === `${doubao}*`));
});

test("macOS srt grants doubao CLI local IPC so real doubao ACP can initialize", () => {
  const { home, cwd } = world();
  const settings = settingsOf(compileSandboxPolicy(boundary, { cwd, home, platform: "darwin" }));
  assert.deepEqual(settings.network.allowUnixSockets, [
    `/private/tmp/dcli-${process.getuid()}`,
    path.join(home, "Library/Application Support/doubao_cli/aha_net"),
  ]);
  assert.deepEqual(settings.network.allowMachLookup, [
    "doubao-cli-*",
    "com.apple.SystemConfiguration.DNSConfiguration",
    "com.apple.SystemConfiguration.configd",
    "com.apple.trustd.agent",
  ]);
  const linux = settingsOf(compileSandboxPolicy(boundary, { cwd, home, platform: "linux", linuxDependenciesAvailable: true }));
  assert.equal(linux.network.allowUnixSockets, undefined, "macOS-only IPC grants must not leak to Linux");
  assert.equal(linux.network.allowMachLookup, undefined, "macOS-only IPC grants must not leak to Linux");
});

test("macOS direct-network doubao sessions use the srt filesystem-only launcher", () => {
  const { home, cwd } = world();
  const spec = buildSandboxSpawnSpec({
    command: "/opt/bin/doubao",
    args: ["acp", "serve", "-y"],
    env: { HOME: home, PATH: "/usr/bin" },
    cwd,
    home,
    platform: "darwin",
    boundary,
    allowedDomains: ["www.doubao.com:443"],
    directNetwork: true,
  });
  assert.equal(spec.command, process.execPath);
  assert.match(spec.args[0], /lib\/srt-fs-only-launcher\.mjs$/);
  assert.equal(spec.args[1], "--settings");
  assert.deepEqual(spec.args.slice(3), ["--", "/opt/bin/doubao", "acp", "serve", "-y"]);
  assert.equal(spec.enforcement.network, "srt-filesystem-only-unrestricted-network");
  assert.equal(spec.enforcement.workspaceWrites, "os-sandbox");
  assert.equal(spec.policy.osSandbox.directNetwork, true);
  // Other platforms must keep the srt CLI proxy allowlist unchanged.
  const linux = buildSandboxSpawnSpec({
    command: "/opt/bin/doubao",
    args: ["acp", "serve", "-y"],
    env: { HOME: home, PATH: "/usr/bin" },
    cwd,
    home,
    platform: "linux",
    boundary,
    allowedDomains: ["www.doubao.com:443"],
    directNetwork: true,
    linuxDependenciesAvailable: true,
  });
  assert.equal(linux.enforcement.network, "srt-proxy-allowlist");
});

test("srt is available on darwin/linux/win32 when the pinned package is installed", () => {
  const { home, cwd } = world();
  for (const platform of ["darwin", "linux", "win32"]) {
    const policy = compileSandboxPolicy(boundary, { cwd, home, platform, linuxDependenciesAvailable: true });
    assert.equal(policy.osSandbox.available, true, platform);
    assert.equal(policy.osSandbox.backend, `${platform}:srt`);
    assert.equal(policy.network.backend, "srt-proxy-allowlist");
  }
});

test("linux srt requires bwrap and socat on PATH; missing deps degrade to policy-only", () => {
  const { home, cwd } = world();
  const policy = compileSandboxPolicy(boundary, {
    cwd, home, platform: "linux", linuxDependenciesAvailable: false,
  });
  assert.equal(policy.osSandbox.available, false);
  assert.equal(policy.osSandbox.profile, null);
  assert.equal(policy.osSandbox.backend, "process-policy");
  // With FACET_SANDBOX_REQUIRE the same host fails closed instead of lying.
  assert.throws(
    () => compileSandboxPolicy(boundary, {
      cwd, home, platform: "linux", linuxDependenciesAvailable: false, requireOsSandbox: true,
    }),
    (err) => err.code === "SANDBOX_UNAVAILABLE" && err.details?.linuxDependenciesAvailable === false,
  );
  assert.equal(srtOsSandboxAvailable({ platform: "linux", envPath: "/nonexistent" }), false);
  assert.equal(srtOsSandboxAvailable({ platform: "darwin", envPath: "/nonexistent" }), Boolean(resolveSrtCliPath()));
});

test("requireOsSandbox fails closed instead of pretending enforcement", () => {
  const { home, cwd } = world();
  assert.throws(
    () => buildSandboxSpawnSpec({
      command: "/bin/echo", args: ["x"], cwd, boundary, home,
      platform: "linux", srtCliPath: "/nonexistent/srt/dist/cli.js", requireOsSandbox: true,
    }),
    (err) => err.code === "SANDBOX_UNAVAILABLE" && /SANDBOX_UNAVAILABLE/.test(err.message),
  );
  // Without the requirement the same host degrades honestly (policy-only).
  const spec = buildSandboxSpawnSpec({
    command: "/bin/echo", args: ["x"], cwd, boundary, home,
    platform: "linux", srtCliPath: "/nonexistent/srt/dist/cli.js",
  });
  assert.equal(spec.enforcement.hostWrites, "policy-only");
  assert.equal(spec.enforcement.network, "declared-allowlist-audit-only");
});

test("spawn spec wraps with the pinned srt CLI and writes a per-spawn settings file", () => {
  const { home, cwd } = world();
  const spec = buildSandboxSpawnSpec({
    command: "/bin/echo", args: ["x"], cwd, boundary, home,
    platform: process.platform, allowedDomains: ["api.anthropic.com:443"], linuxDependenciesAvailable: true,
  });
  assert.equal(spec.command, process.execPath);
  assert.equal(spec.args[0], spec.policy.osSandbox.command);
  assert.equal(spec.args[0].endsWith("/dist/cli.js"), true);
  assert.deepEqual(spec.args.slice(1, 4), ["--settings", spec.policy.osSandbox.settingsPath, "--"]);
  assert.deepEqual(spec.args.slice(4), ["/bin/echo", "x"]);
  assert.equal(spec.enforcement.backend, `${process.platform}:srt`);
  assert.equal(spec.enforcement.reads, "srt-deny-read");
  assert.equal(spec.enforcement.network, "srt-proxy-allowlist");
  assert.equal(spec.enforcement.osSandboxRequired, false);
  assert.ok(Array.isArray(spec.enforcement.writeDenies) && spec.enforcement.writeDenies.length > 0);
  const written = JSON.parse(fs.readFileSync(spec.policy.osSandbox.settingsPath, "utf8"));
  assert.deepEqual(written.network.allowedDomains, ["api.anthropic.com:443"]);
  assert.ok(written.filesystem.allowWrite.includes(cwd));
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(spec.policy.osSandbox.settingsPath).mode & 0o777, 0o600);
  }
});

test("Windows spawn spec routes stdin through the host bridge (srt-win exec has no stdin)", () => {
  const { home, cwd } = world();
  const spec = buildSandboxSpawnSpec({
    command: process.execPath, args: ["agent.js"], cwd, boundary, home,
    platform: "win32", allowedDomains: ["api.anthropic.com:443"],
  });
  assert.equal(spec.enforcement.backend, "win32:srt");
  assert.equal(spec.args[0].endsWith(".cjs"), true, "args[0] is the host bridge script");
  assert.match(path.basename(spec.args[0]), /^\.facet-srt-win-bridge-[0-9a-f]+\.cjs$/);
  assert.match(path.basename(spec.args[1]), /^\.facet-srt-win-stdin-\d+-[0-9a-f]+\.relay$/);
  assert.equal(path.dirname(spec.args[1]), cwd, "relay lives in the allowWrite task cwd");
  assert.equal(spec.args[2], spec.policy.osSandbox.command);
  assert.deepEqual(spec.args.slice(3, 6), ["--settings", spec.policy.osSandbox.settingsPath, "-c"]);
  assert.match(spec.args[6], /facet-srt-win-launcher-[0-9a-f]+\.cjs/);
  assert.match(spec.args[6], /facet-srt-win-payload-[0-9a-f]+\.json/);
  const payloadFile = (fs.readdirSync(cwd).find((f) => /^\.facet-srt-win-payload-/.test(f)) || "");
  assert.ok(payloadFile, "payload is materialized in cwd");
  const payload = JSON.parse(fs.readFileSync(path.join(cwd, payloadFile), "utf8"));
  assert.equal(payload.stdinRelay, spec.args[1]);
  const check = spawnSync(process.execPath, ["--check", spec.args[0]], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
  const launcher = fs.readFileSync(path.join(cwd, fs.readdirSync(cwd).find((f) => /^\.facet-srt-win-launcher-/.test(f))), "utf8");
  assert.match(launcher, /stdinRelay/);
  assert.match(launcher, /pumpRelay/);
  assert.match(launcher, /child\.stdin\.end\(\)/);
});

test("Windows host bridge forwards stdin to the wrapped process and cleans the relay", async () => {
  const { home, cwd } = world();
  const spec = buildSandboxSpawnSpec({
    command: process.execPath, args: ["agent.js"], cwd, boundary, home, platform: "win32",
  });
  const bridgeScript = spec.args[0];
  // Stand-in for the srt CLI + in-sandbox launcher: tail the relay file the
  // bridge writes (this is exactly what the Windows launcher does) and echo.
  const fakeSrt = path.join(cwd, "fake-srt-cli.cjs");
  fs.writeFileSync(fakeSrt, `const fs = require("node:fs");\n` +
    `const relay = process.argv[2]; const eof = relay + ".eof"; let off = 0;\n` +
    `const t = setInterval(() => {\n` +
    `  try { const st = fs.statSync(relay); if (st.size > off) { const len = st.size - off; const buf = Buffer.alloc(len);\n` +
    `    const fd = fs.openSync(relay, "r"); const n = fs.readSync(fd, buf, 0, len, off); fs.closeSync(fd); off += n;\n` +
    `    process.stdout.write("ECHO:" + buf.subarray(0, n).toString()); } } catch {}\n` +
    `  if (fs.existsSync(eof)) { clearInterval(t); process.exit(0); }\n` +
    `}, 10);\n`);
  const relayPath = path.join(cwd, ".relay-test.relay");
  const child = spawn(process.execPath, [bridgeScript, relayPath, fakeSrt, relayPath], {
    cwd, env: { ...process.env }, stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => { stdout += String(d); });
  child.stderr.on("data", (d) => { stderr += String(d); });
  child.stdin.write("hello\n");
  for (let i = 0; i < 100 && !stdout.includes("ECHO:hello"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(fs.existsSync(relayPath), "relay file exists while the session is live");
  assert.match(stdout, /ECHO:hello/, `first chunk delivered (got ${JSON.stringify(stdout)}; ${stderr})`);
  child.stdin.write("world\n");
  child.stdin.end();
  const code = await new Promise((resolve) => child.once("exit", (c) => resolve(c)));
  assert.equal(code, 0, stderr);
  assert.match(stdout, /ECHO:hello/);
  assert.match(stdout, /ECHO:world/);
  assert.equal(fs.existsSync(relayPath), false, "relay is removed on exit");
  assert.equal(fs.existsSync(`${relayPath}.eof`), false, "eof marker is removed on exit");
});

test("URL allowlist parsing normalizes only http(s) URLs with explicit ports", () => {
  assert.equal(allowedDomainForUrl("https://api.example.com/v1"), "api.example.com:443");
  assert.equal(allowedDomainForUrl("http://127.0.0.1:8787/v1"), "127.0.0.1:8787");
  assert.equal(allowedDomainForUrl("agent"), null);
  assert.deepEqual(allowedDomainsFromValue("http://localhost:9000/x,https://b.example.com"), ["localhost:9000", "b.example.com:443"]);
});

test("landing is refused when the harness has no spot for the declared context", () => {
  const saved = process.env.FACET_CONTEXT_LANDING;
  try {
    delete process.env.FACET_CONTEXT_LANDING;
    assert.throws(
      () => assertContextLanding({ harnessName: "doubao", parts: ["persona", "skills"], log: { warn() {} } }),
      (err) => err.code === "CONTEXT_LANDING_UNSUPPORTED" && /persona, skills/.test(err.message),
    );
    process.env.FACET_CONTEXT_LANDING = "degrade";
    assert.equal(assertContextLanding({ harnessName: "doubao", parts: ["persona"], log: { warn() {} } }).contextLanding, "degraded");
    delete process.env.FACET_CONTEXT_LANDING;
    assert.equal(assertContextLanding({ harnessName: "claude-code", parts: [], log: { warn() {} } }).contextLanding, "landed");
    // mcpServers alone never blocks a deployment: the mount travels on the wire.
    assert.equal(assertContextLanding({ harnessName: "doubao", parts: ["mcpServers"], log: { warn() {} } }).contextLanding, "landed");
  } finally {
    if (saved === undefined) delete process.env.FACET_CONTEXT_LANDING;
    else process.env.FACET_CONTEXT_LANDING = saved;
  }
});

test("catalog: doubao/kimi declare no landing spot for persona or skills", () => {
  for (const harness of ["doubao", "kimi"]) {
    const landing = acpLandingFor(harness);
    // Either no layout at all, or a layout with neither instructionsFile nor
    // skillsDir — both mean the declared context has nowhere to land, which is
    // exactly what assertContextLanding refuses.
    assert.ok(landing === null || (!landing.personaFile && !landing.skillsDir), `${harness} must have no landing spot`);
  }
  assert.ok(acpLandingFor("claude-code")?.personaFile, "claude-code still lands a persona file");
});

test("macOS srt filesystem-only launcher grants mach-register for doubao-cli-* (bootstrap_check_in)", () => {
  // 实测（2027-01-02）：不补这条 Seatbelt 规则，doubao CLI 的共享 js-service
  // backend 无法 bootstrap_check_in doubao-cli-<uuid>（Permission denied 1100），
  // frontend 等 30s 连接共享服务超时 → acp serve exit code 3 → ACP initialize
  // failed。settings 的 allowMachLookup 只生成 mach-lookup，srt 不支持 register。
  const src = fs.readFileSync(new URL("../lib/srt-fs-only-launcher.mjs", import.meta.url), "utf8");
  assert.match(src, /\(allow mach-register \(global-name-prefix "doubao-cli-"\)\)/);
  assert.match(src, /\(allow system-socket \(socket-domain AF_UNIX\)\)/);
  assert.match(src, /\(allow network\*\)/);
});
