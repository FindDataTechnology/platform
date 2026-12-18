import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CARRIER_NAME,
  NORM_CARRIER_ROLES,
  agentIdsFromPack,
  carrierRolesFromPack,
  checkCarrierRoles,
  checkNormCounts,
  checkRoleSet,
  checkVocabulary,
  countConstraintFiles,
  extractNormCounts,
  languageSection,
  locatePack,
  parseLanguageNames,
  walkStrings,
} from "./check-tide-norm-drift.mjs";

const GATE = fileURLToPath(new URL("./check-tide-norm-drift.mjs", import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(GATE), "..");
const PAAS_CONTEXT = path.join(REPO_ROOT, "CONTEXT.md");

const healthy = (n) => `${n} 条硬约束`;
const nameLines = (names) => [...names].map((n) => `**${n}**:\n说明\n_Avoid_: 别写\n`).join("\n");

function runGate(args, env = {}) {
  try {
    const stdout = execFileSync(process.execPath, [GATE, ...args], {
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, ...env },
    });
    return { rc: 0, stdout, stderr: "" };
  } catch (err) {
    return { rc: err.status ?? -1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

test("contract pins: carrier name and exactly the four injection roles", () => {
  assert.equal(CARRIER_NAME, "tide-norm-carrier");
  assert.deepEqual([...NORM_CARRIER_ROLES].sort(), [
    "tide-implementer",
    "tide-proposer",
    "tide-reviewer",
    "tide-verifier",
  ]);
});

test("CLI --self-test runs its four negative fixtures and exits 0", () => {
  const out = runGate(["--self-test"]);
  assert.equal(out.rc, 0, out.stderr);
  assert.match(out.stdout, /self-test OK/);
});

test("group 1: role set check is bidirectional", () => {
  const aligned = ["tide-implementer", "tide-reviewer"];
  assert.deepEqual(checkRoleSet(aligned, ["tide-implementer", "tide-reviewer"]), {
    inPaasNotPack: [],
    inPackNotPaas: [],
    ok: true,
  });
  const missingInPack = checkRoleSet([...aligned, "tide-planner"], aligned);
  assert.deepEqual(missingInPack.inPaasNotPack, ["tide-planner"]);
  assert.equal(missingInPack.ok, false);
  const extraInPack = checkRoleSet(aligned, [...aligned, "tide-operator"]);
  assert.deepEqual(extraInPack.inPackNotPaas, ["tide-operator"]);
  assert.equal(extraInPack.ok, false);
  assert.deepEqual(agentIdsFromPack({ agents: [{ id: "a" }, {}, { id: "" }, { id: "b" }] }), ["a", "b"]);
});

test("group 2: norm-count extraction reads the number off the phrase", () => {
  assert.deepEqual(extractNormCounts("四条硬约束 五条硬约束 7 条硬约束 五条工作区硬约束"), [4, 5, 7, 5]);
  // a count must not swallow the next phrase across punctuation
  assert.deepEqual(extractNormCounts("五条硬约束；四条硬约束"), [5, 4]);
  assert.deepEqual(extractNormCounts("没有硬约束常量"), []);
});

test("group 2: expected count follows the real .md file population, not a fixed literal", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "tide-norm-count-"));
  try {
    for (let i = 0; i < 5; i += 1) writeFileSync(path.join(tmp, `c${i}.md`), "# c\n");
    assert.equal(countConstraintFiles(tmp), 5);
    writeFileSync(path.join(tmp, "sixth.md"), "# c\n");
    assert.equal(countConstraintFiles(tmp), 6); // adding a file moves the judge
    writeFileSync(path.join(tmp, "ignored.txt"), "x");
    assert.equal(countConstraintFiles(tmp), 6);
    // a fresh 5-file dir makes "五条" green; a 6-file dir makes the same string red.
    const strings = walkStrings({ skills: [{ content: healthy(5) }] }, "manifest.json");
    assert.deepEqual(checkNormCounts(strings, 5), []);
    assert.deepEqual(checkNormCounts(strings, 6), [
      { file: "manifest.json", path: ".skills[0].content", expected: 6, actual: 5 },
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("group 3: exactly the four injection roles declare the carrier", () => {
  assert.deepEqual(checkCarrierRoles(new Set(NORM_CARRIER_ROLES)), { missing: [], extra: [], ok: true });
  assert.deepEqual(checkCarrierRoles(new Set(["tide-implementer"])).missing, NORM_CARRIER_ROLES.slice(1));
  assert.deepEqual(checkCarrierRoles(new Set([...NORM_CARRIER_ROLES, "tide-steward"])).extra, ["tide-steward"]);
  const pack = {
    agents: [
      { id: "tide-implementer", resources: { skills: [CARRIER_NAME] } },
      { id: "tide-dispatch", resources: { skills: ["tide-openspec-workflow"] } },
    ],
  };
  assert.deepEqual([...carrierRolesFromPack(pack)], ["tide-implementer"]);
});

test("group 4: vocabulary compares carrier names against the source union", () => {
  const source = new Set(["甲", "乙"]);
  assert.deepEqual(checkVocabulary(new Set(["甲", "乙"]), source), { missing: [], extra: [], ok: true });
  assert.deepEqual(checkVocabulary(new Set(["甲"]), source).missing, ["乙"]);
  assert.deepEqual(checkVocabulary(new Set(["甲", "丙"]), source).extra, ["丙"]);
});

test("group 4: Language section stops at the next H2 (later headings must not leak in)", () => {
  const text = [
    "## Language",
    "",
    "**正名甲**:",
    "说明",
    "",
    "## 运行时生命周期",
    "",
    "**不在语言节里的词**:",
    "说明",
    "",
  ].join("\n");
  const names = parseLanguageNames(languageSection(text));
  assert.deepEqual([...names], ["正名甲"]);
  assert.equal(languageSection("## 别的\n**x**:\n"), "");
});

test("group 4 on the real paas CONTEXT: Language names are a stable non-empty set", () => {
  const names = parseLanguageNames(languageSection(readFileSync(PAAS_CONTEXT, "utf8")));
  assert.ok(names.size > 20, `expected the real Language section to have many names, got ${names.size}`);
  assert.ok(names.has("用户单元（Cell）"), "a pinned real name must be present");
  assert.ok(!names.has("不该进并集"), "the section must stop before later headings");
});

test("locatePack accepts both a fleet-packs root and a tide-coding-roles dir", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "tide-norm-locate-"));
  try {
    const asRoot = path.join(tmp, "root");
    mkdirSync(path.join(asRoot, "tide", "tide-coding-roles"), { recursive: true });
    mkdirSync(path.join(asRoot, "tide", "tide-coding-fleet"), { recursive: true });
    writeFileSync(path.join(asRoot, "tide", "tide-coding-roles", "manifest.json"), "{}");
    writeFileSync(path.join(asRoot, "tide", "tide-coding-fleet", "manifest.json"), "{}");
    assert.ok(locatePack(asRoot), "fleet-packs root shape");

    const asRoleDir = path.join(tmp, "packs", "tide", "tide-coding-roles");
    mkdirSync(asRoleDir, { recursive: true });
    mkdirSync(path.join(tmp, "packs", "tide", "tide-coding-fleet"), { recursive: true });
    writeFileSync(path.join(asRoleDir, "manifest.json"), "{}");
    writeFileSync(path.join(tmp, "packs", "tide", "tide-coding-fleet", "manifest.json"), "{}");
    assert.ok(locatePack(asRoleDir), "roles-dir shape (the CI TIDE_PACK_DIR spelling)");

    assert.equal(locatePack(path.join(tmp, "empty")), null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── CLI end-to-end: a sealed fixture, one break per group ───────────────────
// The carrier is generated from the real sources (paas CONTEXT + a fixture root
// CONTEXT), so it is consistent by construction and does not rot when the
// sources evolve. Each test then breaks exactly one group.
function makeFixture({ roleAgents, constraintCount = 5 } = {}) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "tide-norm-e2e-"));
  const rootContext = path.join(tmp, "CONTEXT.md");
  const constraints = path.join(tmp, "constraints");
  const packs = path.join(tmp, "fleet-packs");
  const rolesDir = path.join(packs, "tide", "tide-coding-roles");
  const fleetDir = path.join(packs, "tide", "tide-coding-fleet");
  mkdirSync(constraints, { recursive: true });
  mkdirSync(rolesDir, { recursive: true });
  mkdirSync(fleetDir, { recursive: true });

  const rootNames = ["根正名甲", "根正名乙"];
  writeFileSync(
    rootContext,
    ["## Language", "", ...rootNames.map((n) => `**${n}**:\n说明\n`), "## 别的节", "", "**不该进并集**:\n"].join("\n"),
  );
  for (let i = 0; i < constraintCount; i += 1) writeFileSync(path.join(constraints, `c${i}.md`), "# c\n");

  const sourceNames = new Set([
    ...rootNames,
    ...parseLanguageNames(languageSection(readFileSync(PAAS_CONTEXT, "utf8"))),
  ]);
  const carrier = `---\nname: ${CARRIER_NAME}\ndescription: 五条硬约束\n---\n\n## 词汇规范\n\n${nameLines(sourceNames)}\n`;

  const agents = roleAgents.map((id) => ({
    id,
    name: id,
    resources: { skills: NORM_CARRIER_ROLES.includes(id) ? [CARRIER_NAME] : [] },
  }));
  const roles = {
    name: "tide-coding-roles",
    agents,
    skills: [{ name: CARRIER_NAME, description: `五条硬约束 ${CARRIER_NAME}`, content: carrier }],
  };
  const fleet = {
    name: "tide-coding-fleet",
    description: healthy(constraintCount),
    skills: [],
    agents: [],
    fleet: { members: [] },
  };
  writeFileSync(path.join(rolesDir, "manifest.json"), JSON.stringify(roles, null, 2));
  writeFileSync(path.join(fleetDir, "manifest.json"), JSON.stringify(fleet, null, 2));
  return { tmp, packs, rolesPath: path.join(rolesDir, "manifest.json"), fleetPath: path.join(fleetDir, "manifest.json") };
}

async function roleAgentsValue() {
  const mod = await import("./tide-run-backlog.mjs");
  return Object.values(mod.ROLE_AGENTS);
}

test("e2e: a consistent fixture is green; breaking each group turns rc=1 with a named finding", async () => {
  const roleAgents = await roleAgentsValue();
  const fx = makeFixture({ roleAgents });
  try {
    const green = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(green.rc, 0, green.stderr);

    // group 1: drop a role's agent from the pack
    const roles = JSON.parse(readFileSync(fx.rolesPath, "utf8"));
    writeFileSync(
      fx.rolesPath,
      JSON.stringify({ ...roles, agents: roles.agents.filter((a) => a.id !== "tide-reviewer") }, null, 2),
    );
    const g1 = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g1.rc, 1, g1.stderr);
    assert.match(g1.stderr, /group 1 .*tide-reviewer/);
    writeFileSync(fx.rolesPath, JSON.stringify(roles, null, 2));

    // group 2: add a sixth constraint file without touching the "五条" strings
    writeFileSync(path.join(fx.tmp, "constraints", "sixth.md"), "# c\n");
    const g2 = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g2.rc, 1, g2.stderr);
    assert.match(g2.stderr, /group 2 .*says 5 条硬约束.*has 6 file/);
    rmSync(path.join(fx.tmp, "constraints", "sixth.md"));

    // group 3: a fifth role declares the carrier
    const withExtra = {
      ...roles,
      agents: roles.agents.map((a) =>
        a.id === "tide-dispatch" ? { ...a, resources: { skills: [CARRIER_NAME] } } : a,
      ),
    };
    writeFileSync(fx.rolesPath, JSON.stringify(withExtra, null, 2));
    const g3 = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g3.rc, 1, g3.stderr);
    assert.match(g3.stderr, /group 3 .*extra.*tide-dispatch/);
    writeFileSync(fx.rolesPath, JSON.stringify(roles, null, 2));

    // group 4: one source name missing from the carrier
    const carrier = roles.skills[0].content;
    const stripped = carrier.replace("**根正名甲**:", "**别的名字**:");
    const withDrift = { ...roles, skills: [{ ...roles.skills[0], content: stripped }] };
    writeFileSync(fx.rolesPath, JSON.stringify(withDrift, null, 2));
    const g4 = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g4.rc, 1, g4.stderr);
    assert.match(g4.stderr, /group 4 .*missing.*根正名甲/);
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("e2e: environment errors exit 2 instead of pretending green", async () => {
  const roleAgents = await roleAgentsValue();
  const fx = makeFixture({ roleAgents });
  try {
    const noPack = runGate(["--pack", path.join(fx.tmp, "nope")], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(noPack.rc, 2, noPack.stderr);
    assert.match(noPack.stderr, /pack manifests missing/);

    rmSync(path.join(fx.tmp, "constraints"), { recursive: true, force: true });
    const noConstraints = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(noConstraints.rc, 2, noConstraints.stderr);
    assert.match(noConstraints.stderr, /constraints directory missing/);
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("real sibling fleet-packs: the gate reaches a verdict (rc 0 or 1), never rc 2", (t) => {
  const root = path.resolve(REPO_ROOT, "..", "fleet-packs");
  if (!existsSync(path.join(root, "tide", "tide-coding-roles", "manifest.json"))) {
    return t.skip("no sibling fleet-packs checkout");
  }
  const out = runGate(["--pack", root]);
  assert.ok(out.rc === 0 || out.rc === 1, `expected a verdict, got rc=${out.rc}: ${out.stderr}`);
});
