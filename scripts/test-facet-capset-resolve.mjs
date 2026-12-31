#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// facet-capability-assembly 故事 us-capset-resolve 场景判据（openspec: facet-capset-resolve-evidence）。
//
// 证据对象是真实用户面 `facet capability resolve --json`（真实 CLI 子进程，不 mock）：
//   ac-capset-resolve-mixed      仓库 packs + 目标「…deep 还是 demo…全流程」+ proposer：selected 含
//                                tide-explore(why=role) / tide-goal(why=role) / tide-flow(why=match,score=3)，
//                                成本按 SKILL.md 独立估算对账，usedTokens=选中之和 ≤ 8000，deferred 全为 no_match，
//                                excluded 含 tide-guide:rbac-onboarding(reason=permission)，目录原子全量账平；
//                                v0 基线快照（4b0da68060，tide-guide v1.14.0）锁定故事原文数字
//                                1926/1588/3611、usedTokens=7125、deferred=31
//   ac-capset-resolve-digest     同输入重复 resolve 得逐字节相同快照与同一 sha256 digest；改任一 selected 条目
//                                后 verifyCapabilitySetSnapshot 返回 ok=false 且报 digest mismatch
//   ac-capset-resolve-permission rbac-onboarding 声明 permissions=["rbac.onboarding"]：未授权时在
//                                excluded(reason=permission)，--allow-permission rbac.onboarding 后进入候选并被 selected
//   ac-capset-resolve-budget     --require 三能力声明成本合计超 --max-tokens 1000：退出非零、stdout 无截断快照、
//                                stderr 返回结构化 CAPABILITY_BUDGET_EXCEEDED（含 usedTokens 与 maxTokens）
//
// 用法：node scripts/test-facet-capset-resolve.mjs --story us-capset-resolve --scenario <id> | --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { catalogFromPacksDir, estimateSkillCostTokens } from "../lib/capability-catalog.js";
import { verifyCapabilitySetSnapshot } from "../packages/facet-kernel/src/capability-assembly.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "facet/cli/facet.js");
const REPO_PACKS = path.join(ROOT, "packs");
const STORY = "us-capset-resolve";
const SCENARIOS = [
  "ac-capset-resolve-mixed",
  "ac-capset-resolve-digest",
  "ac-capset-resolve-permission",
  "ac-capset-resolve-budget",
];
const RESOLVE_GOAL = "来了一个新需求，想对齐目标判断该走 deep 还是 demo，然后走全流程";
// 故事原文 Given 的仓库状态（tide-guide v1.14.0、12 条声明、16 个 pack）：
// 2026-12-25 fix 车道 v0 落地提交；后续仓库演进不改变这一历史事实。
const V0_COMMIT = "4b0da68060";
const V0_SELECTED = [
  { id: "tide-guide:tide-explore", why: "role", cost: 1926, score: 0 },
  { id: "tide-guide:tide-goal", why: "role", cost: 1588, score: 0 },
  { id: "tide-guide:tide-flow", why: "match", cost: 3611, score: 3 },
];
const V0_BUDGET = { maxTokens: 8000, usedTokens: 7125, remainingTokens: 875 };
const V0_DEFERRED = 31;

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function binPath(name, candidates) {
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return name;
}

const GIT_BIN = binPath("git", ["/usr/bin/git", "/opt/homebrew/bin/git"]);
const TAR_BIN = binPath("tar", ["/usr/bin/tar", "/bin/tar"]);

function cleanCliEnv() {
  const env = { ...process.env };
  for (const key of [
    "FACET_PACKS_DIR",
    "FACET_PROFILES_DIR",
    "FACET_WORK_STORE_URL",
    "FACET_WORK_SPACE",
    "FACET_ROOT",
  ]) {
    delete env[key];
  }
  // 本机 ~/.facet/core-env.json 会把 FACET_PACKS_DIR 指到发布树；把该入口指向
  // 不存在的文件（空串会被 loadCliCoreEnvDefaults 当作缺省再读 home），
  // 让 `facet capability resolve` 走仓库 defaultPacksDir（脚本所在检出）。
  env.FACET_CORE_ENV_FILE = "/nonexistent/capset-resolve-core-env.json";
  return env;
}

function runResolve(args = []) {
  const res = spawnSync(process.execPath, [CLI, "capability", "resolve", ...args, "--json"], {
    cwd: ROOT,
    env: cleanCliEnv(),
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(
    res.error,
    undefined,
    `facet capability resolve spawn failed: ${res.error?.message ?? "unknown"}`,
  );
  return {
    status: res.status,
    stdout: String(res.stdout ?? ""),
    stderr: String(res.stderr ?? ""),
  };
}

function lastJson(text, label) {
  const lines = String(text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      /* keep scanning */
    }
  }
  assert.fail(`${label}: no JSON line in output\nstdout:\n${text}`);
}

function resolveOk(args, label) {
  const res = runResolve(args);
  assert.equal(
    res.status,
    0,
    `${label}: facet capability resolve exited ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
  );
  const doc = lastJson(res.stdout, label);
  assert.equal(doc.ok, true, `${label}: resolve output ok must be true`);
  return doc;
}

function skillCost(packsDir, packId, skillName) {
  const cost = estimateSkillCostTokens(path.join(packsDir, packId), skillName);
  assert.ok(
    Number.isInteger(cost) && cost > 0,
    `skill ${packId}:${skillName} cost estimate missing under ${packsDir}`,
  );
  return cost;
}

// 目录原子全量账平：selected + deferred + excluded 必须恰好划分 catalog 的全部原子。
function assertAtomAccounting(set, packsDir, label) {
  const catalog = catalogFromPacksDir(packsDir);
  const atomIds = new Set(catalog.atoms.map((a) => a.id));
  const bucketIds = [...set.selected, ...set.deferred, ...set.excluded].map((e) => e.id);
  assert.equal(
    bucketIds.length,
    atomIds.size,
    `${label}: selected+deferred+excluded (${bucketIds.length}) must equal catalog atoms (${atomIds.size})`,
  );
  assert.equal(new Set(bucketIds).size, bucketIds.length, `${label}: atom ids must not repeat across buckets`);
  for (const id of bucketIds) {
    assert.ok(atomIds.has(id), `${label}: snapshot lists unknown atom '${id}'`);
  }
  const seen = new Set(bucketIds);
  for (const id of atomIds) {
    assert.ok(seen.has(id), `${label}: catalog atom '${id}' missing from snapshot buckets`);
  }
}

function extractV0Packs(dir) {
  const probe = spawnSync(GIT_BIN, ["-C", ROOT, "cat-file", "-e", `${V0_COMMIT}^{commit}`], {
    encoding: "utf8",
  });
  assert.equal(
    probe.status,
    0,
    `v0 baseline commit ${V0_COMMIT} not available in this checkout (${probe.stderr || probe.error || "missing"})`,
  );
  const archive = spawnSync(
    GIT_BIN,
    ["-C", ROOT, "archive", "--format=tar", V0_COMMIT, "packs"],
    { maxBuffer: 256 * 1024 * 1024 },
  );
  assert.equal(archive.error, undefined, `git archive failed: ${archive.error?.message}`);
  assert.equal(
    archive.status,
    0,
    `git archive ${V0_COMMIT} packs failed: ${String(archive.stderr ?? "")}`,
  );
  const tarFile = path.join(dir, "v0-packs.tar");
  fs.writeFileSync(tarFile, archive.stdout);
  const extracted = spawnSync(TAR_BIN, ["-xf", tarFile, "-C", dir], { encoding: "utf8" });
  assert.equal(extracted.error, undefined, `tar extract failed: ${extracted.error?.message}`);
  assert.equal(extracted.status, 0, `tar extract failed: ${extracted.stderr}`);
  return path.join(dir, "packs");
}

// ── ac-capset-resolve-mixed ─────────────────────────────────────────────────
async function checkResolveMixed() {
  // 1) 当前仓库默认路径：facet capability resolve --goal … --role proposer --json（无 --packs-dir）
  const doc = resolveOk(["--goal", RESOLVE_GOAL, "--role", "proposer"], "current");
  assert.equal(
    path.resolve(doc.packsDir),
    REPO_PACKS,
    `default resolve must read checkout packs/, got ${doc.packsDir}`,
  );
  assert.deepEqual(doc.skipped, [], "all repo packs parse");
  const set = doc.capabilitySet;
  assert.equal(set.schema, "capability-set/1");
  assert.deepEqual(
    set.selected.map((s) => ({ id: s.id, why: s.why, score: s.score })),
    [
      { id: "tide-guide:tide-explore", why: "role", score: 0 },
      { id: "tide-guide:tide-goal", why: "role", score: 0 },
      { id: "tide-guide:tide-flow", why: "match", score: 3 },
    ],
  );
  for (const [index, name] of [
    [0, "tide-explore"],
    [1, "tide-goal"],
    [2, "tide-flow"],
  ]) {
    assert.equal(
      set.selected[index].cost,
      skillCost(REPO_PACKS, "tide-guide", name),
      `${name}: selected cost must equal the SKILL.md byte estimate`,
    );
  }
  const used = set.selected.reduce((sum, s) => sum + s.cost, 0);
  assert.equal(set.budget.maxTokens, 8000);
  assert.equal(set.budget.usedTokens, used, "usedTokens is the sum of the selected costs");
  assert.equal(set.budget.remainingTokens, 8000 - used);
  assert.ok(set.budget.usedTokens <= 8000, "usedTokens must stay within the default 8000 budget");
  assert.ok(set.deferred.length > 0);
  assert.ok(set.deferred.every((d) => d.reason === "no_match"), "only unmatched atoms are deferred here");
  const excluded = set.excluded.find((e) => e.id === "tide-guide:rbac-onboarding");
  assert.ok(excluded, "permission-gated atom is never silently dropped");
  assert.equal(excluded.reason, "permission");
  assert.deepEqual(excluded.missing, ["rbac.onboarding"]);
  assert.deepEqual(verifyCapabilitySetSnapshot(set), { ok: true, errors: [] });
  assertAtomAccounting(set, REPO_PACKS, "current");
  assert.equal(
    doc.registry.atomCount,
    set.selected.length + set.deferred.length + set.excluded.length,
    "registry atomCount matches the bucket total",
  );

  // 2) 故事原文 Given 的仓库快照：v0 基线（tide-guide v1.14.0，12 条声明）锁定原文数字
  const dir = tempDir("capset-resolve-v0-");
  try {
    const v0PacksDir = extractV0Packs(dir);
    const v0Doc = resolveOk(
      ["--packs-dir", v0PacksDir, "--goal", RESOLVE_GOAL, "--role", "proposer"],
      "v0",
    );
    assert.deepEqual(v0Doc.skipped, []);
    const v0Set = v0Doc.capabilitySet;
    assert.equal(v0Set.schema, "capability-set/1");
    assert.deepEqual(
      v0Set.selected.map((s) => ({ id: s.id, why: s.why, cost: s.cost, score: s.score })),
      V0_SELECTED,
      "v0 baseline snapshot must reproduce the story's selected costs/why/score",
    );
    assert.equal(v0Set.budget.maxTokens, V0_BUDGET.maxTokens);
    assert.equal(v0Set.budget.usedTokens, V0_BUDGET.usedTokens);
    assert.equal(v0Set.budget.remainingTokens, V0_BUDGET.remainingTokens);
    assert.ok(v0Set.budget.usedTokens <= v0Set.budget.maxTokens);
    assert.equal(v0Set.deferred.length, V0_DEFERRED, `v0 deferred=${v0Set.deferred.length}`);
    assert.ok(v0Set.deferred.every((d) => d.reason === "no_match"));
    const v0Excluded = v0Set.excluded.find((e) => e.id === "tide-guide:rbac-onboarding");
    assert.ok(v0Excluded, "v0 snapshot must exclude tide-guide:rbac-onboarding");
    assert.equal(v0Excluded.reason, "permission");
    assert.deepEqual(v0Excluded.missing, ["rbac.onboarding"]);
    assert.deepEqual(verifyCapabilitySetSnapshot(v0Set), { ok: true, errors: [] });
    assertAtomAccounting(v0Set, v0PacksDir, "v0");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ── ac-capset-resolve-digest ────────────────────────────────────────────────
async function checkResolveDigest() {
  const args = ["--goal", RESOLVE_GOAL, "--role", "proposer"];
  const a = resolveOk(args, "first").capabilitySet;
  const b = resolveOk(args, "second").capabilitySet;
  assert.match(a.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(a.digest, b.digest, "repeated resolve with the same inputs must keep the digest");
  assert.deepEqual(a, b, "repeated resolve with the same inputs must reproduce the snapshot");
  assert.deepEqual(verifyCapabilitySetSnapshot(a), { ok: true, errors: [] });

  const tampers = [
    ["id", (s) => { s.selected[0].id = "tide-guide:other"; }],
    ["pack", (s) => { s.selected[0].pack = "other-pack"; }],
    ["kind", (s) => { s.selected[0].kind = "mcp"; }],
    ["ref", (s) => { s.selected[0].ref = "other-ref"; }],
    ["summary", (s) => { s.selected[0].summary = "篡改摘要"; }],
    ["cost", (s) => { s.selected[0].cost += 1; }],
    ["why", (s) => { s.selected[0].why = "match"; }],
    ["score", (s) => { s.selected[0].score = 99; }],
    ["selected[2].cost", (s) => { s.selected[2].cost += 1; }],
  ];
  for (const [field, mutate] of tampers) {
    const tampered = JSON.parse(JSON.stringify(a));
    mutate(tampered);
    const check = verifyCapabilitySetSnapshot(tampered);
    assert.equal(check.ok, false, `tampering selected.${field} must fail verification`);
    assert.ok(
      check.errors.some((e) => /digest does not match/.test(e) && /digest mismatch/.test(e)),
      `${field}: expected digest mismatch, got ${check.errors.join("; ")}`,
    );
  }
}

// ── ac-capset-resolve-permission ────────────────────────────────────────────
async function checkResolvePermission() {
  const manifestFile = path.join(REPO_PACKS, "tide-guide", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  const decl = (Array.isArray(manifest?.capabilities) ? manifest.capabilities : []).find(
    (c) => c?.id === "rbac-onboarding",
  );
  assert.ok(decl, "packs/tide-guide must declare capability rbac-onboarding");
  assert.ok(
    Array.isArray(decl.permissions) && decl.permissions.includes("rbac.onboarding"),
    `rbac-onboarding must declare permissions=["rbac.onboarding"], got ${JSON.stringify(decl.permissions)}`,
  );

  const goal = "接入权限";
  const denied = resolveOk(["--goal", goal, "--role", "proposer"], "denied");
  const deniedSet = denied.capabilitySet;
  assert.equal(deniedSet.selected.some((s) => s.id === "tide-guide:rbac-onboarding"), false);
  const excluded = deniedSet.excluded.find((e) => e.id === "tide-guide:rbac-onboarding");
  assert.ok(excluded, "ungranted permission-gated atom must be excluded, not dropped");
  assert.equal(excluded.reason, "permission");
  assert.deepEqual(excluded.missing, ["rbac.onboarding"]);
  assert.deepEqual(verifyCapabilitySetSnapshot(deniedSet), { ok: true, errors: [] });

  const granted = resolveOk(
    ["--goal", goal, "--role", "proposer", "--allow-permission", "rbac.onboarding"],
    "granted",
  );
  const grantedSet = granted.capabilitySet;
  assert.equal(
    grantedSet.excluded.some((e) => e.id === "tide-guide:rbac-onboarding"),
    false,
    "granted atom must leave excluded",
  );
  assert.equal(grantedSet.deferred.some((e) => e.id === "tide-guide:rbac-onboarding"), false);
  const picked = grantedSet.selected.find((s) => s.id === "tide-guide:rbac-onboarding");
  assert.ok(picked, "granted atom must enter candidates and be selected when the goal matches");
  assert.equal(picked.why, "match");
  assert.deepEqual(verifyCapabilitySetSnapshot(grantedSet), { ok: true, errors: [] });
}

// ── ac-capset-resolve-budget ────────────────────────────────────────────────
async function checkResolveBudget() {
  const required = ["tide-guide:tide-explore", "tide-guide:tide-goal", "tide-guide:tide-flow"];
  const expectedUsed =
    skillCost(REPO_PACKS, "tide-guide", "tide-explore") +
    skillCost(REPO_PACKS, "tide-guide", "tide-goal") +
    skillCost(REPO_PACKS, "tide-guide", "tide-flow");
  const res = runResolve([
    "--goal", RESOLVE_GOAL,
    "--role", "proposer",
    "--require", required[0],
    "--require", required[1],
    "--require", required[2],
    "--max-tokens", "1000",
  ]);
  assert.notEqual(res.status, 0, "required cost over --max-tokens must exit non-zero");
  assert.equal(res.status, 1, `expected exit 1 for CAPABILITY_BUDGET_EXCEEDED, got ${res.status}`);
  assert.equal(String(res.stdout).trim(), "", "no truncated snapshot may be emitted on stdout");
  const payload = lastJson(res.stderr, "budget");
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, "CAPABILITY_BUDGET_EXCEEDED");
  const details = payload.error.details ?? {};
  assert.equal(details.usedTokens, expectedUsed, "usedTokens must be the declared cost sum of the required atoms");
  assert.equal(details.maxTokens, 1000);
  assert.ok(details.usedTokens > details.maxTokens);
  assert.deepEqual(details.required, [...required].sort());
  assert.equal(Object.hasOwn(payload, "capabilitySet"), false, "no truncated capability set is returned");
}

const RUNNERS = {
  "ac-capset-resolve-mixed": checkResolveMixed,
  "ac-capset-resolve-digest": checkResolveDigest,
  "ac-capset-resolve-permission": checkResolvePermission,
  "ac-capset-resolve-budget": checkResolveBudget,
};

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

async function main() {
  const story = argValue("--story");
  if (story && story !== STORY) {
    console.error(`unknown story '${story}' (this probe covers ${STORY})`);
    process.exit(2);
  }
  const all = process.argv.includes("--all");
  const scenario = argValue("--scenario");
  const selected = all ? SCENARIOS : scenario ? [scenario] : [];
  if (selected.length === 0) {
    console.error(
      `usage: node scripts/test-facet-capset-resolve.mjs --story ${STORY} --scenario <id>\n` +
        `       node scripts/test-facet-capset-resolve.mjs --all\n` +
        `scenarios: ${SCENARIOS.join(", ")}`,
    );
    process.exit(2);
  }
  let failed = false;
  for (const id of selected) {
    const run = RUNNERS[id];
    if (!run) {
      console.error(`unknown scenario '${id}'`);
      process.exit(2);
    }
    try {
      await run();
      console.log(`pass ${STORY}.${id}`);
    } catch (err) {
      failed = true;
      console.error(`FAIL ${STORY}.${id}: ${err?.stack ?? err}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

await main();