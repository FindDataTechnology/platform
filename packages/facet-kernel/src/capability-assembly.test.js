// Capability assembly (capability-set/1): pure kernel tests.
// Run: node --test packages/facet-kernel/src/capability-assembly.test.js

import test from "node:test";
import assert from "node:assert/strict";
import {
  CAPABILITY_SET_SCHEMA,
  validateCapabilityDeclarations,
  capabilityAtomsFromManifest,
  scoreCapabilityAtom,
  resolveCapabilitySet,
  capabilitySetDigest,
  verifyCapabilitySetSnapshot,
} from "./capability-assembly.js";

const MANIFEST = {
  id: "demo-pack",
  name: "演示包",
  skills: [
    { name: "alpha", description: "甲技能" },
    { name: "beta", description: "乙技能" },
    { name: "gamma", description: "丙技能" },
  ],
  mcpServers: [{ registryName: "fd-memory" }],
  capabilities: [
    {
      id: "alpha",
      kind: "skill",
      ref: "alpha",
      summary: "甲：目标对齐",
      provides: ["目标对齐", "alpha"],
      triggers: ["新需求", "目标"],
      requires: ["beta"],
      cost: 300,
      roles: ["planner"],
    },
    {
      id: "beta",
      kind: "skill",
      ref: "beta",
      summary: "乙：派发",
      provides: ["派发", "dispatch"],
      triggers: ["派任务"],
      cost: 200,
    },
    {
      id: "gamma",
      kind: "skill",
      ref: "gamma",
      summary: "丙：权限操作",
      provides: ["权限"],
      triggers: ["切权限"],
      cost: 100,
      permissions: ["rbac.write"],
    },
    {
      id: "mem",
      kind: "mcp",
      ref: "fd-memory",
      summary: "永忆 MCP",
      provides: ["memory", "记忆"],
      triggers: ["记住"],
      cost: 500,
    },
  ],
};

function atoms() {
  return capabilityAtomsFromManifest(MANIFEST);
}

// ── validation ──────────────────────────────────────────────────────────────

test("validateCapabilityDeclarations: a valid section returns no errors", () => {
  assert.deepEqual(validateCapabilityDeclarations(MANIFEST.capabilities, { manifest: MANIFEST }), []);
});

test("validateCapabilityDeclarations: rejects a non-array and unknown keys", () => {
  const notArray = validateCapabilityDeclarations({}, {});
  assert.equal(notArray[0].code, "capability_section_invalid");
  const withUnknown = validateCapabilityDeclarations([{ id: "a", kind: "skill", ref: "alpha", bogus: 1 }], { manifest: MANIFEST });
  assert.ok(withUnknown.some((e) => e.code === "capability_decl_unknown_key" && e.entry === "capabilities[0].bogus"));
});

test("validateCapabilityDeclarations: kind, duplicate id, unresolved ref, dangling requires, bad cost", () => {
  const errors = validateCapabilityDeclarations(
    [
      { id: "a", kind: "weapon", ref: "alpha" },
      { id: "a", kind: "skill", ref: "alpha" },
      { id: "b", kind: "skill", ref: "not-a-skill" },
      { id: "c", kind: "skill", ref: "beta", requires: ["nope"] },
      { id: "d", kind: "skill", ref: "gamma", requires: ["d"] },
      { id: "e", kind: "skill", ref: "beta", cost: -5 },
    ],
    { manifest: MANIFEST },
  );
  const codes = errors.map((e) => e.code);
  assert.ok(codes.includes("capability_kind_invalid"));
  assert.ok(codes.includes("capability_id_duplicate"));
  assert.ok(codes.includes("capability_ref_unresolved"));
  assert.ok(codes.includes("capability_requires_unresolved"));
  assert.ok(codes.includes("capability_requires_invalid"));
  assert.ok(codes.includes("capability_cost_invalid"));
});

test("validateCapabilityDeclarations: mcp ref must be declared in manifest.mcpServers", () => {
  const errors = validateCapabilityDeclarations([{ id: "m", kind: "mcp", ref: "ghost-mcp" }], { manifest: MANIFEST });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "capability_ref_unresolved");
});

// ── manifest → atoms ────────────────────────────────────────────────────────

test("capabilityAtomsFromManifest: declared atoms win; undeclared skills/mcp derive; requires normalize to full ids", () => {
  const manifest = {
    ...MANIFEST,
    skills: [...MANIFEST.skills, { name: "delta", description: "丁技能（未声明）" }],
    mcpServers: [{ registryName: "fd-memory" }, { registryName: "fd-library" }],
  };
  const list = capabilityAtomsFromManifest(manifest);
  const byId = new Map(list.map((a) => [a.id, a]));
  assert.equal(byId.get("demo-pack:alpha").origin, "declared");
  assert.deepEqual(byId.get("demo-pack:alpha").requires, ["demo-pack:beta"]);
  assert.equal(byId.get("demo-pack:delta").origin, "derived");
  assert.equal(byId.get("demo-pack:delta").cost, null);
  assert.ok(byId.get("demo-pack:mcp.fd-library"), "undeclared mcp derives");
  // The declared `mem` atom covers fd-memory, so it must NOT be derived a second time.
  assert.equal(byId.get("demo-pack:mcp.fd-memory"), undefined);
  assert.equal(list.filter((a) => a.kind === "mcp" && a.ref === "fd-memory").length, 1);
});

test("capabilityAtomsFromManifest: packId option overrides a missing manifest.id", () => {
  const list = capabilityAtomsFromManifest({ name: "no-id", skills: ["solo"] }, { packId: "dir-name" });
  assert.equal(list[0].id, "dir-name:solo");
  assert.equal(list[0].pack, "dir-name");
});

// ── scoring ─────────────────────────────────────────────────────────────────

test("scoreCapabilityAtom: trigger weighs 3, provides 2; latin terms match on word boundaries; CJK on substring", () => {
  const alpha = atoms().find((a) => a.id === "demo-pack:alpha");
  const beta = atoms().find((a) => a.id === "demo-pack:beta");
  assert.equal(scoreCapabilityAtom("来了一个新需求", alpha), 3, "trigger hit");
  assert.equal(scoreCapabilityAtom("做一下目标对齐", alpha), 5, "trigger 目标 (3) + provides 目标对齐 (2)");
  assert.equal(scoreCapabilityAtom("需要派发", beta), 2, "provides only");
  assert.equal(scoreCapabilityAtom("这个 goalkeeper 比赛", alpha), 0, "latin term 'goal' must not hit 'goalkeeper'");
  assert.equal(scoreCapabilityAtom("unrelated text", alpha), 0);
});

// ── resolver ────────────────────────────────────────────────────────────────

test("resolveCapabilitySet: role pulls required atoms plus the dependency closure", () => {
  const set = resolveCapabilitySet({ goal: "随便做点什么", role: "planner", catalog: atoms() });
  assert.equal(set.schema, CAPABILITY_SET_SCHEMA);
  const sel = set.selected.map((s) => `${s.id}:${s.why}`);
  assert.deepEqual(sel, ["demo-pack:alpha:role", "demo-pack:beta:dependency"]);
  assert.equal(set.budget.usedTokens, 500, "300 + 200");
  // DEFAULT_TOKEN_BUDGET was recalibrated 8000 → 12000 (2026-12-31, tide-guide
  // core closure); 12000 - 300 - 200 = 11500.
  assert.equal(set.budget.remainingTokens, 11500);
  assert.ok(set.digest.startsWith("sha256:"));
  assert.deepEqual(verifyCapabilitySetSnapshot(set), { ok: true, errors: [] });
});

test("resolveCapabilitySet: every atom is accounted for — selected + deferred + excluded = catalog", () => {
  const set = resolveCapabilitySet({ goal: "派任务", catalog: atoms() });
  assert.equal(set.selected.length + set.deferred.length + set.excluded.length, atoms().length);
  assert.deepEqual(set.selected.map((s) => s.id), ["demo-pack:beta"]);
  const gamma = set.excluded.find((e) => e.id === "demo-pack:gamma");
  assert.equal(gamma.reason, "permission");
  assert.deepEqual(gamma.missing, ["rbac.write"]);
  assert.ok(set.deferred.every((d) => d.reason === "no_match"));
});

test("resolveCapabilitySet: permissions are fail-closed — exclusion by default, selection only after a grant", () => {
  const denied = resolveCapabilitySet({ goal: "切权限", catalog: atoms() });
  assert.equal(denied.selected.length, 0);
  assert.equal(denied.excluded[0].id, "demo-pack:gamma");

  const granted = resolveCapabilitySet({ goal: "切权限", catalog: atoms(), permissions: ["rbac.write"] });
  assert.deepEqual(granted.selected.map((s) => s.id), ["demo-pack:gamma"]);

  const wildcard = resolveCapabilitySet({ goal: "切权限", catalog: atoms(), permissions: ["*"] });
  assert.deepEqual(wildcard.selected.map((s) => s.id), ["demo-pack:gamma"]);

  assert.throws(
    () => resolveCapabilitySet({ goal: "x", catalog: atoms(), required: ["demo-pack:gamma"] }),
    (err) => err.code === "PERMISSION_DENIED" && err.details.missing[0] === "rbac.write",
  );
});

test("resolveCapabilitySet: budget cuts optional atoms (deferred/budget) but still admits a cheaper one that fits", () => {
  // Goal hits both mem (500) and beta (200): budget 650 fits beta only.
  const set = resolveCapabilitySet({ goal: "记住并派任务", catalog: atoms(), budget: { maxTokens: 650 } });
  assert.deepEqual(set.selected.map((s) => s.id), ["demo-pack:beta"]);
  const mem = set.deferred.find((d) => d.id === "demo-pack:mem");
  assert.equal(mem.reason, "budget");
  assert.equal(set.budget.usedTokens, 200);
});

test("resolveCapabilitySet: required cost over budget is an error, never a silent trim", () => {
  assert.throws(
    () => resolveCapabilitySet({ goal: "目标", catalog: atoms(), required: ["demo-pack:alpha"], budget: { maxTokens: 400 } }),
    (err) => err.code === "CAPABILITY_BUDGET_EXCEEDED" && err.details.usedTokens === 500 && err.details.maxTokens === 400,
  );
});

test("resolveCapabilitySet: maxOptional caps matched optional atoms deterministically", () => {
  const set = resolveCapabilitySet({ goal: "新需求派任务记住并切权限", catalog: atoms(), permissions: ["*"], maxOptional: 2 });
  assert.equal(set.selected.filter((s) => s.why === "match").length, 2);
  assert.equal(set.deferred.filter((d) => d.reason === "max_optional").length, 2);
});

test("resolveCapabilitySet: historical utility breaks equal-score ties; cost breaks the next tie", () => {
  const catalog = [
    { id: "p:cheap", kind: "skill", ref: "cheap", provides: ["x"], cost: 100 },
    { id: "p:dear", kind: "skill", ref: "dear", provides: ["x"], cost: 300 },
  ];
  const byCost = resolveCapabilitySet({ goal: "do x", catalog, budget: { maxTokens: 300 } });
  assert.deepEqual(byCost.selected.map((s) => s.id), ["p:cheap"], "cheaper wins when utility is equal");

  const byUtility = resolveCapabilitySet({
    goal: "do x",
    catalog,
    budget: { maxTokens: 300 },
    stats: { "p:dear": { attempts: 10, passes: 9 }, "p:cheap": { attempts: 10, passes: 1 } },
  });
  assert.deepEqual(byUtility.selected.map((s) => s.id), ["p:dear"], "higher utility outranks cost");
});

test("resolveCapabilitySet: unknown required id and dangling dependency are fail-closed errors", () => {
  assert.throws(
    () => resolveCapabilitySet({ goal: "x", catalog: atoms(), required: ["demo-pack:nope"] }),
    (err) => err.code === "UNKNOWN_CAPABILITY",
  );
  const broken = [{ id: "p:a", kind: "skill", ref: "a", requires: ["p:missing"] }];
  assert.throws(
    () => resolveCapabilitySet({ goal: "x", catalog: broken, required: ["p:a"] }),
    (err) => err.code === "MISSING_DEPENDENCY",
  );
});

test("resolveCapabilitySet: empty goal is rejected", () => {
  assert.throws(() => resolveCapabilitySet({ goal: "   ", catalog: atoms() }), (err) => err.code === "INVALID_GOAL");
});

test("digest: deterministic for identical inputs, changes with goal / shortlist / budget, snapshot verification catches tampering", () => {
  const a = resolveCapabilitySet({ goal: "派任务", catalog: atoms() });
  const b = resolveCapabilitySet({ goal: "派任务", catalog: atoms() });
  assert.equal(a.digest, b.digest);
  assert.equal(capabilitySetDigest(a), a.digest);

  const otherGoal = resolveCapabilitySet({ goal: "派任务！", catalog: atoms() });
  assert.notEqual(a.digest, otherGoal.digest);
  const otherBudget = resolveCapabilitySet({ goal: "派任务", catalog: atoms(), budget: { maxTokens: 9999 } });
  assert.notEqual(a.digest, otherBudget.digest);

  const tampered = { ...a, selected: [...a.selected, { id: "demo-pack:mem", pack: "demo-pack", kind: "mcp", ref: "fd-memory", summary: "", cost: 500, why: "match", score: 99 }] };
  const check = verifyCapabilitySetSnapshot(tampered);
  assert.equal(check.ok, false);
  assert.ok(check.errors.some((e) => e.includes("capabilitySet.digest does not match its contents") && e.includes("digest mismatch")));

  const wrongSchema = verifyCapabilitySetSnapshot({ ...a, schema: "capability-set/2" });
  assert.equal(wrongSchema.ok, false);
});

test("digest: tampering any field of a selected entry or the catalog digest is reported as a digest mismatch", () => {
  const set = resolveCapabilitySet({ goal: "派任务", catalog: atoms() });
  assert.equal(set.selected.length, 1);
  const tampers = [
    ["id", (s) => { s.selected[0].id = "demo-pack:other"; }],
    ["pack", (s) => { s.selected[0].pack = "other-pack"; }],
    ["kind", (s) => { s.selected[0].kind = "mcp"; }],
    ["ref", (s) => { s.selected[0].ref = "other-ref"; }],
    ["summary", (s) => { s.selected[0].summary = "篡改摘要"; }],
    ["cost", (s) => { s.selected[0].cost += 1; }],
    ["why", (s) => { s.selected[0].why = "role"; }],
    ["score", (s) => { s.selected[0].score = 99; }],
    ["catalogDigest", (s) => { s.catalogDigest = `sha256:${"0".repeat(64)}`; }],
  ];
  for (const [field, mutate] of tampers) {
    const tampered = JSON.parse(JSON.stringify(set));
    mutate(tampered);
    const check = verifyCapabilitySetSnapshot(tampered);
    assert.equal(check.ok, false, `tampering ${field} must fail verification`);
    assert.ok(
      check.errors.some((e) => /digest does not match/.test(e) && /digest mismatch/.test(e)),
      `${field}: expected digest mismatch, got ${check.errors.join("; ")}`,
    );
  }
});

test("resolveCapabilitySet: explicit optional atoms are non-required preferences (why=optional)", () => {
  // goal matches nothing → explicit optional is still a candidate and gets selected
  const pref = resolveCapabilitySet({ goal: "毫不相干的诉求", catalog: atoms(), optional: ["demo-pack:beta"] });
  assert.deepEqual(pref.selected.map((s) => [s.id, s.why]), [["demo-pack:beta", "optional"]]);
  // required wins when the same id is listed as both required and optional
  const both = resolveCapabilitySet({ goal: "x", catalog: atoms(), required: ["demo-pack:beta"], optional: ["demo-pack:beta"] });
  assert.deepEqual(both.selected.map((s) => [s.id, s.why]), [["demo-pack:beta", "required"]]);
  // explicit preference ranks ahead of ordinary matched candidates
  const ranked = resolveCapabilitySet({ goal: "派任务 记住", catalog: atoms(), optional: ["demo-pack:mem"], budget: { maxTokens: 600 } });
  assert.deepEqual(ranked.selected.map((s) => [s.id, s.why]), [["demo-pack:mem", "optional"]]);
  assert.ok(ranked.deferred.some((d) => d.id === "demo-pack:beta" && d.reason === "budget"), "matched but outranked candidate is deferred by budget, not dropped");
});

test("resolveCapabilitySet: explicit optional unknown id fails closed; permission/budget/cap defer without error", () => {
  assert.throws(
    () => resolveCapabilitySet({ goal: "x", catalog: atoms(), optional: ["demo-pack:nope"] }),
    (err) => err.code === "UNKNOWN_CAPABILITY",
  );
  // ungranted permission → excluded(reason=permission), never selected
  const denied = resolveCapabilitySet({ goal: "x", catalog: atoms(), optional: ["demo-pack:gamma"] });
  assert.deepEqual(denied.selected, []);
  assert.ok(denied.excluded.some((e) => e.id === "demo-pack:gamma" && e.reason === "permission"));
  // over budget → deferred(budget)
  const tight = resolveCapabilitySet({ goal: "x", catalog: atoms(), optional: ["demo-pack:beta"], budget: { maxTokens: 100 } });
  assert.deepEqual(tight.selected, []);
  assert.ok(tight.deferred.some((d) => d.id === "demo-pack:beta" && d.reason === "budget"));
  // optional cap 0 → deferred(max_optional)
  const capped = resolveCapabilitySet({ goal: "x", catalog: atoms(), optional: ["demo-pack:beta"], maxOptional: 0 });
  assert.deepEqual(capped.selected, []);
  assert.ok(capped.deferred.some((d) => d.id === "demo-pack:beta" && d.reason === "max_optional"));
});
