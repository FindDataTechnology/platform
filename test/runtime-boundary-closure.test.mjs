// harden-acp-runtime-boundary: the boundary is only real if the policy says so
// and the spawn actually carries it. These are pure-policy assertions (no model,
// no network); the live behaviour is proven by
// scripts/probe-acp-boundary-closure.mjs against /usr/bin/sandbox-exec.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileSandboxPolicy, buildSandboxSpawnSpec } from "../lib/runtime-sandbox.js";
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
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "sbx-cwd-"));
  return { home: real(home), cwd: real(cwd) };
};

const boundary = { workspaceWrites: "task-cwd-only", hostWrites: "forbidden", secrets: "by-reference" };

test("write roots grant only runtime state, never the harness config tree", () => {
  const { home, cwd } = world();
  const policy = compileSandboxPolicy(boundary, { cwd, home, platform: "darwin" });
  assert.ok(policy.writeRoots.includes(path.join(home, ".claude", "projects")), "session log dir must be writable");
  assert.ok(policy.writeRoots.includes(path.join(home, ".codex", "sessions")), "codex sessions dir must be writable");
  assert.ok(!policy.writeRoots.includes(path.join(home, ".claude")), "~/.claude as a whole must NOT be writable");
  assert.ok(!policy.writeRoots.includes(path.join(home, ".codex")), "~/.codex as a whole must NOT be writable");
  assert.ok(!policy.writeRoots.includes(path.join(home, ".config")), "~/.config must NOT be writable");
  assert.ok(!policy.writeRoots.includes(path.join(home, "Doubao")), "the user workspace must NOT be writable");
});

test("profile carries explicit deny rules after the allow block", () => {
  const { home, cwd } = world();
  const policy = compileSandboxPolicy(boundary, {
    cwd, home, platform: "darwin", sandboxExecPath: process.execPath,
  });
  assert.ok(policy.writeDenies.some((d) => d.endsWith("/.claude/settings.json")));
  assert.ok(policy.writeDenies.some((d) => d.endsWith("/.codex/config.toml")));
  assert.ok(policy.writeDenies.some((d) => d.endsWith("/.config")));
  const profile = policy.osSandbox.profile ?? "";
  assert.match(profile, /\(deny file-write\*\)/);
  const lastDeny = profile.lastIndexOf("(deny file-write*");
  const allow = profile.indexOf("(allow file-write*");
  assert.ok(lastDeny > allow, "deny block must come after the allow block (SBPL: later rules win)");
  assert.match(profile, /subpath .*\.claude\/settings\.json/);
});

test("doubao 自己的会话库 ~/Doubao/chats 在 deny 之后单独放行，~/Doubao 其余仍然禁写", () => {
  const { home, cwd } = world();
  const policy = compileSandboxPolicy(boundary, { cwd, home, platform: "darwin", sandboxExecPath: process.execPath });
  const chats = path.join(home, "Doubao", "chats");
  assert.deepEqual(policy.writeReAllows, [chats], "只开 chats 这一个子目录");
  assert.ok(!policy.writeRoots.includes(path.join(home, "Doubao")), "整棵 ~/Doubao 不在写根里");
  const profile = policy.osSandbox.profile ?? "";
  const lastDeny = profile.lastIndexOf("(deny file-write*");
  const lastAllow = profile.lastIndexOf("(allow file-write*");
  assert.ok(lastAllow > lastDeny, "放行必须排在 deny 之后（SBPL 后者生效）");
  assert.match(profile.slice(lastAllow), /subpath .*Doubao\/chats/);
});

test("requireOsSandbox fails closed instead of pretending enforcement", () => {
  const { home, cwd } = world();
  assert.throws(
    () => buildSandboxSpawnSpec({ command: "/bin/echo", args: ["x"], cwd, boundary, home, platform: "linux", requireOsSandbox: true }),
    (err) => err.code === "SANDBOX_UNAVAILABLE" && /SANDBOX_UNAVAILABLE/.test(err.message),
  );
  // Without the requirement the same host degrades honestly (policy-only).
  const spec = buildSandboxSpawnSpec({ command: "/bin/echo", args: ["x"], cwd, boundary, home, platform: "linux" });
  assert.equal(spec.enforcement.hostWrites, "policy-only");
});

test("darwin spawn spec wraps with sandbox-exec and reports what it does not cover", () => {
  const { home, cwd } = world();
  const spec = buildSandboxSpawnSpec({
    command: "/bin/echo", args: ["x"], cwd, boundary, home,
    platform: "darwin", sandboxExecPath: process.execPath,
  });
  assert.equal(spec.command, process.execPath);
  assert.deepEqual(spec.args.slice(0, 2), ["-p", spec.policy.osSandbox.profile]);
  assert.equal(spec.enforcement.backend, "darwin:sandbox-exec");
  assert.equal(spec.enforcement.reads, "unrestricted");
  assert.equal(spec.enforcement.network, "declared-allowlist-audit-only");
  assert.equal(spec.enforcement.osSandboxRequired, false);
  assert.ok(Array.isArray(spec.enforcement.writeDenies) && spec.enforcement.writeDenies.length > 0);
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
