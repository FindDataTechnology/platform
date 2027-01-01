#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// facet-capability-assembly 故事 us-capset-declare 场景判据（openspec: facet-capset-declare-evidence）。
//
// 证据对象是真实生产路径，不 mock：
//   ac-capset-declare-valid      真实 validatePackManifest（发布门/安装门共用）与真实 capability catalog；
//                                合法声明产出 origin=declared 原子，未知键/不存在 requires/未声明 skill 或 mcp ref 被点名拒绝
//   ac-capset-declare-derived    无 capabilities[] 的存量 manifest 经真实 catalog 派生 origin=derived 原子，
//                                SKILL.md 字节/3 成本夹在 120..20000，不被跳过
//   ac-capset-declare-tide-guide 真实执行 `facet capability catalog --json`：当前仓库 packs 目录与 manifest
//                                独立统计对账（packs/atoms/declared/derived/skipped 一致、declared ref 可解析），
//                                并在 v0 基线快照（4b0da68060，tide-guide v1.14.0 12 条声明）上锁定故事原文数字
//                                16/35/12/23/0（当前仓已演进，数字另做等价对账，不用旧数字冒充当前状态）

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validatePackManifest } from "../lib/pack-manifest.js";
import { catalogFromPacksDir } from "../lib/capability-catalog.js";
import {
  CAPABILITY_DECL_ID_RE,
  CAPABILITY_KINDS,
} from "../packages/facet-kernel/src/capability-assembly.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "facet/cli/facet.js");
const STORY = "us-capset-declare";
const SCENARIOS = [
  "ac-capset-declare-valid",
  "ac-capset-declare-derived",
  "ac-capset-declare-tide-guide",
];
// 故事原文 Given 的仓库状态（tide-guide v1.14.0、12 条声明、16 个 pack）：
// 2026-12-25 fix 车道 v0 落地提交；后续仓库演进不改变这一历史事实。
const V0_COMMIT = "4b0da68060";
const V0_COUNTS = { packs: 16, atoms: 35, declared: 12, derived: 23, skipped: 0 };

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePack(packsDir, dirName, manifest, skillBodies = {}) {
  const packDir = path.join(packsDir, dirName);
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const [name, body] of Object.entries(skillBodies)) {
    const skillDir = path.join(packDir, "skills", name);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), body);
  }
  return packDir;
}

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
  // 让 `facet capability catalog --json` 走仓库 defaultPacksDir（脚本所在检出）。
  env.FACET_CORE_ENV_FILE = "/nonexistent/capset-declare-core-env.json";
  return env;
}

function binPath(name, candidates) {
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return name;
}

const GIT_BIN = binPath("git", ["/usr/bin/git", "/opt/homebrew/bin/git"]);
const TAR_BIN = binPath("tar", ["/usr/bin/tar", "/bin/tar"]);

function runCatalog(args = []) {
  const res = spawnSync(process.execPath, [CLI, "capability", "catalog", ...args, "--json"], {
    cwd: ROOT,
    env: cleanCliEnv(),
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(
    res.error,
    undefined,
    `facet capability catalog spawn failed: ${res.error?.message ?? "unknown"}`,
  );
  assert.equal(
    res.status,
    0,
    `facet capability catalog exited ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
  );
  const lines = String(res.stdout ?? "")
    .trim()
    .split("\n")
    .filter(Boolean);
  try {
    return JSON.parse(lines.at(-1));
  } catch (err) {
    assert.fail(`catalog output is not JSON: ${err?.message ?? err}\nstdout:\n${res.stdout}`);
  }
}

function manifestSkillNames(manifest) {
  return (Array.isArray(manifest?.skills) ? manifest.skills : [])
    .map((s) => (typeof s === "string" ? s : s?.name))
    .filter((s) => typeof s === "string" && s.trim())
    .map((s) => s.trim());
}

function manifestMcpNames(manifest) {
  return (Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : [])
    .map((s) => (typeof s === "string" ? s : s?.registryName))
    .filter((s) => typeof s === "string" && s.trim())
    .map((s) => s.trim());
}

function readRepoManifests(packsDir) {
  const dirs = fs
    .readdirSync(packsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const manifests = new Map();
  let packDirs = 0;
  for (const dirName of dirs) {
    const file = path.join(packsDir, dirName, "manifest.json");
    if (!fs.existsSync(file)) continue;
    packDirs += 1;
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    const packId =
      typeof manifest?.id === "string" && manifest.id.trim() ? manifest.id.trim() : dirName;
    assert.ok(!manifests.has(packId), `duplicate pack id '${packId}' in ${packsDir}`);
    manifests.set(packId, { dirName, manifest });
  }
  return { packDirs, manifests };
}

// 独立于 catalog 实现，按 manifest 内容重算 declared/derived 应有数量。
function expectedManifestCounts(manifest) {
  const rawDeclared = Array.isArray(manifest?.capabilities) ? manifest.capabilities : [];
  const byId = new Map();
  for (const decl of rawDeclared) {
    if (!decl || typeof decl !== "object" || Array.isArray(decl)) continue;
    if (typeof decl.id !== "string" || !CAPABILITY_DECL_ID_RE.test(decl.id)) continue;
    if (!CAPABILITY_KINDS.includes(decl.kind)) continue;
    byId.set(decl.id, decl);
  }
  const declaredSkillRefs = new Set();
  const declaredMcpRefs = new Set();
  for (const decl of byId.values()) {
    const ref = String(decl.ref ?? decl.id).trim();
    if (decl.kind === "skill") declaredSkillRefs.add(ref);
    if (decl.kind === "mcp") declaredMcpRefs.add(ref);
  }
  const derivedSkills = manifestSkillNames(manifest).filter((name) => !declaredSkillRefs.has(name)).length;
  const derivedMcps = manifestMcpNames(manifest).filter((name) => !declaredMcpRefs.has(name)).length;
  return { declared: byId.size, derived: derivedSkills + derivedMcps };
}

function assertDeclaredRefsResolve(catalog, manifests, label) {
  let declaredAtoms = 0;
  for (const atom of catalog.atoms) {
    if (atom.origin !== "declared") continue;
    declaredAtoms += 1;
    const entry = manifests.get(atom.pack);
    assert.ok(entry, `${label}: declared atom '${atom.id}' references unknown pack '${atom.pack}'`);
    const { manifest } = entry;
    if (atom.kind === "skill") {
      assert.ok(
        manifestSkillNames(manifest).includes(atom.ref),
        `${label}: declared atom '${atom.id}' ref '${atom.ref}' not found in manifest.skills`,
      );
    } else if (atom.kind === "mcp") {
      assert.ok(
        manifestMcpNames(manifest).includes(atom.ref),
        `${label}: declared atom '${atom.id}' ref '${atom.ref}' not found in manifest.mcpServers`,
      );
    } else {
      const decls = Array.isArray(manifest?.capabilities) ? manifest.capabilities : [];
      assert.ok(
        decls.some((d) => d?.id === atom.localId && d?.kind === atom.kind && String(d?.ref ?? d?.id).trim() === atom.ref),
        `${label}: declared atom '${atom.id}' not found in manifest.capabilities[]`,
      );
    }
  }
  assert.equal(declaredAtoms, catalog.declared, `${label}: declared atom count mismatch`);
}

function assertCatalogMatchesManifests(catalog, packsDir, label) {
  const { packDirs, manifests } = readRepoManifests(packsDir);
  let declared = 0;
  let derived = 0;
  for (const { manifest } of manifests.values()) {
    const c = expectedManifestCounts(manifest);
    declared += c.declared;
    derived += c.derived;
  }
  assert.equal(catalog.ok, true, `${label}: ok must be true`);
  assert.equal(catalog.packs, packDirs, `${label}: packs=${catalog.packs}, expected ${packDirs}`);
  assert.equal(catalog.declared, declared, `${label}: declared=${catalog.declared}, expected ${declared}`);
  assert.equal(catalog.derived, derived, `${label}: derived=${catalog.derived}, expected ${derived}`);
  assert.equal(catalog.count, declared + derived, `${label}: count must equal declared+derived`);
  assert.equal(catalog.atoms.length, catalog.count, `${label}: atoms length must equal count`);
  assert.deepEqual(catalog.skipped, [], `${label}: skipped must be empty`);
  assertDeclaredRefsResolve(catalog, manifests, label);
  return { packDirs, manifests };
}

// ── ac-capset-declare-valid ─────────────────────────────────────────────────
async function checkDeclareValid() {
  const root = tempDir("capset-declare-valid-");
  try {
    const packsDir = path.join(root, "packs");
    const manifest = {
      id: "demo-pack",
      name: "Demo Pack",
      description: "能力声明校验夹具",
      skills: [
        { name: "alpha", description: "甲技能", content: "---\nname: alpha\n---\n甲技能正文\n" },
        { name: "beta", description: "乙技能", content: "---\nname: beta\n---\n乙技能正文\n" },
      ],
      mcpServers: [{ registryName: "demo-mcp", description: "演示 MCP" }],
      capabilities: [
        {
          id: "alpha",
          kind: "skill",
          ref: "alpha",
          summary: "甲：目标对齐",
          provides: ["目标对齐"],
          triggers: ["新需求"],
          cost: 300,
          requires: ["memory"],
          roles: ["planner"],
          verifiers: ["alpha-smoke"],
        },
        {
          id: "memory",
          kind: "mcp",
          ref: "demo-mcp",
          summary: "演示 MCP",
          triggers: ["记住"],
          cost: 240,
        },
      ],
    };
    writePack(packsDir, "demo-pack", manifest, {
      alpha: "---\nname: alpha\n---\n甲技能正文\n",
      beta: "---\nname: beta\n---\n乙技能正文\n",
    });

    const errors = validatePackManifest(manifest);
    assert.deepEqual(errors, [], `valid capabilities[] rejected: ${JSON.stringify(errors)}`);

    const catalog = catalogFromPacksDir(packsDir);
    assert.equal(catalog.packCount, 1);
    assert.deepEqual(catalog.skipped, []);
    const atoms = new Map(catalog.atoms.map((a) => [a.id, a]));
    const alpha = atoms.get("demo-pack:alpha");
    assert.ok(alpha, "declared skill atom demo-pack:alpha missing");
    assert.equal(alpha.origin, "declared");
    assert.equal(alpha.kind, "skill");
    assert.equal(alpha.ref, "alpha");
    assert.equal(alpha.cost, 300);
    assert.deepEqual(alpha.requires, ["demo-pack:memory"]);
    assert.deepEqual(alpha.roles, ["planner"]);
    assert.deepEqual(alpha.verifiers, ["alpha-smoke"]);

    const memory = atoms.get("demo-pack:memory");
    assert.ok(memory, "declared mcp atom demo-pack:memory missing");
    assert.equal(memory.origin, "declared");
    assert.equal(memory.kind, "mcp");
    assert.equal(memory.ref, "demo-mcp");
    assert.equal(memory.cost, 240);

    const beta = atoms.get("demo-pack:beta");
    assert.ok(beta, "undeclared skill beta should still be derived");
    assert.equal(beta.origin, "derived");

    const invalidCases = [
      {
        name: "unknown key",
        cap: { id: "bad-key", kind: "skill", ref: "alpha", summary: "x", oops: true },
        code: "capability_decl_unknown_key",
        entry: "capabilities[0].oops",
        pattern: /'oops'/,
      },
      {
        name: "nonexistent requires",
        cap: { id: "bad-req", kind: "skill", ref: "alpha", summary: "x", requires: ["ghost"] },
        code: "capability_requires_unresolved",
        entry: "capabilities[0].requires",
        pattern: /'ghost'/,
      },
      {
        name: "undeclared skill ref",
        cap: { id: "bad-skill", kind: "skill", ref: "ghost-skill", summary: "x" },
        code: "capability_ref_unresolved",
        entry: "capabilities[0].ref",
        pattern: /'ghost-skill'/,
      },
      {
        name: "undeclared mcp ref",
        cap: { id: "bad-mcp", kind: "mcp", ref: "ghost-mcp", summary: "x" },
        code: "capability_ref_unresolved",
        entry: "capabilities[0].ref",
        pattern: /'ghost-mcp'/,
      },
    ];
    for (const c of invalidCases) {
      const rejected = validatePackManifest({ ...manifest, capabilities: [c.cap] });
      const hit = rejected.find((e) => e.code === c.code && e.entry === c.entry);
      assert.ok(
        hit,
        `${c.name}: expected error ${c.code} at ${c.entry}, got ${JSON.stringify(rejected)}`,
      );
      assert.match(hit.error, c.pattern, `${c.name}: error must name the offending token`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ── ac-capset-declare-derived ───────────────────────────────────────────────
async function checkDeclareDerived() {
  const root = tempDir("capset-declare-derived-");
  try {
    const packsDir = path.join(root, "packs");
    const manifest = {
      id: "legacy-pack",
      name: "Legacy Pack",
      description: "无 capabilities[] 的存量 pack",
      skills: [
        { name: "tiny", description: "极小正文" },
        { name: "huge", description: "超大正文" },
        { name: "normal", description: "常规正文" },
        { name: "no-body", description: "无 SKILL.md" },
      ],
      mcpServers: [{ registryName: "demo-mcp", description: "演示 MCP" }],
    };
    assert.equal(
      Object.prototype.hasOwnProperty.call(manifest, "capabilities"),
      false,
      "legacy fixture must not declare capabilities[]",
    );
    writePack(packsDir, "legacy-pack", manifest, {
      tiny: "x".repeat(30), // 10 → clamp 120
      huge: "y".repeat(90_000), // 30000 → clamp 20000
      normal: "z".repeat(900), // 300，落在夹区间内
    });

    const catalog = catalogFromPacksDir(packsDir);
    assert.equal(catalog.packCount, 1);
    assert.deepEqual(catalog.skipped, []);
    assert.equal(catalog.atoms.length, 5);
    assert.ok(catalog.atoms.every((a) => a.origin === "derived"), "all atoms must be derived");
    const atoms = new Map(catalog.atoms.map((a) => [a.id, a]));

    const tiny = atoms.get("legacy-pack:tiny");
    assert.ok(tiny, "derived atom legacy-pack:tiny missing");
    assert.equal(tiny.cost, 120);
    assert.equal(tiny.costSource, "estimated-bytes");

    const huge = atoms.get("legacy-pack:huge");
    assert.ok(huge, "derived atom legacy-pack:huge missing");
    assert.equal(huge.cost, 20_000);
    assert.equal(huge.costSource, "estimated-bytes");

    const normal = atoms.get("legacy-pack:normal");
    assert.ok(normal, "derived atom legacy-pack:normal missing");
    assert.equal(normal.cost, 300);
    assert.equal(normal.costSource, "estimated-bytes");

    const noBody = atoms.get("legacy-pack:no-body");
    assert.ok(noBody, "derived atom legacy-pack:no-body missing");
    assert.equal(noBody.cost, null);
    assert.equal(noBody.costSource, undefined);

    const mcp = atoms.get("legacy-pack:mcp.demo-mcp");
    assert.ok(mcp, "derived atom legacy-pack:mcp.demo-mcp missing");
    assert.equal(mcp.kind, "mcp");
    assert.equal(mcp.ref, "demo-mcp");
    assert.equal(mcp.origin, "derived");
    assert.equal(mcp.cost, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ── ac-capset-declare-tide-guide ────────────────────────────────────────────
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

async function checkDeclareTideGuide() {
  // 1) 当前仓库默认路径：facet capability catalog --json（无 --packs-dir）
  const current = runCatalog([]);
  assert.equal(
    path.resolve(current.packsDir),
    path.join(ROOT, "packs"),
    `default catalog must read checkout packs/, got ${current.packsDir}`,
  );
  const { manifests } = assertCatalogMatchesManifests(current, path.join(ROOT, "packs"), "current");
  const currentTide = manifests.get("tide-guide")?.manifest;
  assert.ok(currentTide, "current repo packs missing tide-guide");
  assert.ok(
    Array.isArray(currentTide.capabilities) && currentTide.capabilities.length >= 12,
    `current tide-guide must carry at least the original 12 declarations, got ${currentTide.capabilities?.length}`,
  );
  const currentTideDeclared = current.atoms.filter(
    (a) => a.pack === "tide-guide" && a.origin === "declared",
  );
  assert.equal(
    currentTideDeclared.length,
    currentTide.capabilities.length,
    "current tide-guide declared atom count must equal manifest.capabilities.length",
  );

  // 2) 故事原文 Given 的仓库快照：tide-guide v1.14.0（12 条声明）→ 16/35/12/23/0
  const dir = tempDir("capset-declare-v0-");
  try {
    const v0PacksDir = extractV0Packs(dir);
    const historical = runCatalog(["--packs-dir", v0PacksDir]);
    assert.equal(historical.ok, true, "v0 snapshot catalog ok must be true");
    assert.equal(historical.packs, V0_COUNTS.packs, `v0 packs=${historical.packs}`);
    assert.equal(historical.count, V0_COUNTS.atoms, `v0 atoms=${historical.count}`);
    assert.equal(historical.declared, V0_COUNTS.declared, `v0 declared=${historical.declared}`);
    assert.equal(historical.derived, V0_COUNTS.derived, `v0 derived=${historical.derived}`);
    assert.equal(historical.skipped.length, V0_COUNTS.skipped, `v0 skipped=${historical.skipped.length}`);
    assert.equal(historical.atoms.length, V0_COUNTS.atoms, "v0 atoms array length");
    assertCatalogMatchesManifests(historical, v0PacksDir, "v0");
    const v0Tide = readRepoManifests(v0PacksDir).manifests.get("tide-guide")?.manifest;
    assert.ok(v0Tide, "v0 snapshot missing tide-guide");
    assert.equal(v0Tide.version, "1.14.0", `v0 tide-guide version=${v0Tide.version}`);
    assert.equal(
      Array.isArray(v0Tide.capabilities) ? v0Tide.capabilities.length : 0,
      12,
      "v0 tide-guide must declare 12 capabilities",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const RUNNERS = {
  "ac-capset-declare-valid": checkDeclareValid,
  "ac-capset-declare-derived": checkDeclareDerived,
  "ac-capset-declare-tide-guide": checkDeclareTideGuide,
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
      `usage: node scripts/test-facet-capset-declare.mjs --story ${STORY} --scenario <id>\n` +
        `       node scripts/test-facet-capset-declare.mjs --all\n` +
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