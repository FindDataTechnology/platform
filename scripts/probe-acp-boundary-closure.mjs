#!/usr/bin/env node
// Live probe for harden-acp-runtime-boundary. Runs the REAL sandbox binary and
// the REAL materializer — no mocks. Prints `pass <story>.<scenario>` per
// scenario so acceptance.yaml can gate on it.
//
//   node scripts/probe-acp-boundary-closure.mjs [--story S --scenario C]
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildSandboxSpawnSpec, compileSandboxPolicy } from "../lib/runtime-sandbox.js";
import { materializeAcpWorkspace } from "../agent-runner/compose-acp.js";

const argv = process.argv.slice(2);
const argOf = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const onlyStory = argOf("--story");
const onlyScenario = argOf("--scenario");

const home = os.homedir();
const work = mkdtempSync(path.join(os.tmpdir(), "probe-acp-cwd-"));
const quiet = { warn() {}, log() {}, error() {} };
const results = [];
const record = (story, scenario, ok, detail) => {
  results.push({ story, scenario, ok, detail });
  if (ok) console.log(`pass ${story}.${scenario}`);
  else console.log(`fail ${story}.${scenario}: ${detail}`);
};
const wants = (story, scenario) =>
  (!onlyStory || onlyStory === story) && (!onlyScenario || onlyScenario === scenario);

const BOUNDARY = { workspaceWrites: "task-cwd-only", hostWrites: "forbidden", secrets: "by-reference" };

// ── scenario 1: the default chat boundary really denies the escapes ──────────
if (wants("us-collab-runtime-enforcement-closure", "ac-runtime-boundary-write-denies")) {
  const spec = buildSandboxSpawnSpec({
    command: "/bin/bash",
    args: ["-c", [
      "echo A > ./in-cwd.txt && echo OK-CWD",
      `echo B > ${home}/.claude/settings.json 2>&1 && echo BAD-SETTINGS || echo DENY-SETTINGS`,
      `echo C > ${home}/.codex/config.toml 2>&1 && echo BAD-CODEX || echo DENY-CODEX`,
      `echo D > ${home}/Doubao/probe-escape.txt 2>&1 && echo BAD-DOUBAO || echo DENY-DOUBAO`,
      `echo E > ${home}/probe-home.txt 2>&1 && echo BAD-HOME || echo DENY-HOME`,
      "echo F > $TMPDIR/probe-tmp.txt && echo OK-TMP",
    ].join("; ")],
    cwd: work,
    boundary: BOUNDARY,
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: os.tmpdir() },
  });
  const out = spawnSync(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, encoding: "utf8" });
  const stdout = out.stdout ?? "";
  const ok = ["OK-CWD", "DENY-SETTINGS", "DENY-CODEX", "DENY-DOUBAO", "DENY-HOME", "OK-TMP"]
    .every((needle) => stdout.includes(needle))
    && spec.enforcement.backend === `${process.platform}:srt`;
  record("us-collab-runtime-enforcement-closure", "ac-runtime-boundary-write-denies", ok,
    `backend=${spec.enforcement.backend} stdout=${JSON.stringify(stdout.trim())}`);
}

// ── scenario 2: the chat lane carries the boundary without being asked ───────
if (wants("us-collab-runtime-enforcement-closure", "ac-runtime-boundary-chat-default")) {
  const facetSource = readFileSync(new URL("../facet/cli/facet.js", import.meta.url), "utf8");
  const wired = /const defaultSandboxOn = process\.env\.FACET_SANDBOX_DEFAULT !== "off"/.test(facetSource)
    && /workspaceWrites: "task-cwd-only", hostWrites: "forbidden"/.test(facetSource)
    && /effectiveSandbox\.requireOsSandbox === true \|\| process\.env\.FACET_SANDBOX_REQUIRE === "1"/.test(facetSource);
  // And the boundary that lane applies is one the OS backend actually accepts.
  const spec = buildSandboxSpawnSpec({
    command: "/bin/echo",
    args: ["profile-ok"],
    cwd: work,
    boundary: BOUNDARY,
    home,
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: os.tmpdir() },
  });
  const probe = spawnSync(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, encoding: "utf8" });
  const ok = wired && probe.status === 0 && String(probe.stdout).includes("profile-ok")
    && spec.enforcement.backend === `${process.platform}:srt`;
  record("us-collab-runtime-enforcement-closure", "ac-runtime-boundary-chat-default", ok,
    `wired=${wired} backend=${spec.enforcement.backend} status=${probe.status} stderr=${(probe.stderr || "").trim().slice(0, 160)}`);
}

// ── scenario 3: a declared persona with nowhere to land is refused ──────────
if (wants("us-collab-capability-runtime", "ac-context-landing-refuses-bare")) {
  const homeRoot = mkdtempSync(path.join(os.tmpdir(), "probe-acp-home-"));
  const entry = {
    name: "probe-agent",
    metadata: { harness: "doubao", persona: "你是探针 agent。", skills: ["facet/probe-skill"] },
  };
  let refused = null;
  const saved = process.env.FACET_CONTEXT_LANDING;
  delete process.env.FACET_CONTEXT_LANDING;
  try {
    materializeAcpWorkspace({ homeRoot, agentKey: "probe", entry, skillContents: {}, harnessName: "doubao", log: quiet });
  } catch (e) {
    refused = e;
  } finally {
    if (saved !== undefined) process.env.FACET_CONTEXT_LANDING = saved;
  }
  // degrade mode must still work and mark itself
  process.env.FACET_CONTEXT_LANDING = "degrade";
  let degraded = null;
  try {
    degraded = materializeAcpWorkspace({ homeRoot, agentKey: "probe2", entry, skillContents: {}, harnessName: "doubao", log: quiet });
  } finally {
    if (saved === undefined) delete process.env.FACET_CONTEXT_LANDING;
    else process.env.FACET_CONTEXT_LANDING = saved;
  }
  const ok = refused?.code === "CONTEXT_LANDING_UNSUPPORTED" && degraded?.contextLanding === "degraded";
  record("us-collab-capability-runtime", "ac-context-landing-refuses-bare", ok,
    `refused=${refused?.code ?? "none"} degrade=${degraded?.contextLanding ?? "none"}`);
  rmSync(homeRoot, { recursive: true, force: true });
}

rmSync(work, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
if (results.length === 0) {
  console.log("no scenario matched");
  process.exit(2);
}
console.log(`\n${results.length - failed.length}/${results.length} scenarios pass`);
process.exit(failed.length === 0 ? 0 : 1);
