import test from "node:test";
import assert from "node:assert/strict";
import {
  abilityDigest,
  abilityInterfaceOf,
  abilityRolloutBucket,
  canonicalJson,
  compareSemver,
  diffAbilityManifests,
  normalizeAbilityRefs,
  resolveAbilityBindings,
  satisfiesRange,
  selectVersion,
  validateAbilityInterface,
  validateAbilityManifest,
  validateAbilityPresentation,
} from "./ability.js";

const base = (over = {}) => ({
  schema: "ability/1",
  id: "legal-research",
  name: "法律检索",
  description: "检索法律法规与案例并核验效力",
  version: "1.0.0",
  skills: [{ name: "research", content: "先核验效力，再给结论。" }],
  ...over,
});

test("validateAbilityManifest accepts a minimal skill ability", () => {
  assert.deepEqual(validateAbilityManifest(base()), { ok: true, errors: [] });
});

test("validateAbilityManifest accepts a contract-only ability (no skills/mcpServers)", () => {
  const r = validateAbilityManifest(base({
    skills: undefined,
    domain: "bench",
    summary: "评测批次查询",
    contract: {
      input: "domain，可选 batch",
      output: "评测批次与通过率",
      boundary: "只读",
      verifiers: ["abilities/bench-eval-query/tests/contract.test.mjs"],
    },
  }));
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test("validateAbilityManifest accepts composable kit surfaces with host_mount", () => {
  const r = validateAbilityManifest(base({
    skills: undefined,
    contract: { input: "会话上下文", output: "会话列表", boundary: "宿主注入鉴权" },
    host_mount: { theme: "host", i18n: "host", auth: "host", tenancy: "host", router: "host" },
    toolkit: [{ id: "chat-session-tools", entry: "abilities/chat/toolkit/chat-tools.mjs", tools: [{ name: "list" }] }],
    components: [{ id: "chat-panel", layer: "composite", entry: "abilities/chat/components/ChatPanel.tsx" }],
    dashboards: [{ id: "chat-overview", entry: "abilities/chat/dashboards/chat-overview.spec.json", widgets: [{ id: "w" }] }],
  }));
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test("validateAbilityManifest rejects kit surfaces without host_mount or malformed entries", () => {
  const missingHost = validateAbilityManifest(base({
    skills: undefined,
    contract: { input: "x", output: "y", boundary: "z" },
    toolkit: [{ id: "tools", entry: "x" }],
  }));
  assert.equal(missingHost.ok, false);
  assert.ok(missingHost.errors.some((e) => e.code === "ABILITY_HOST_MOUNT_MISSING"));
  const malformed = validateAbilityManifest(base({
    skills: undefined,
    contract: {},
    toolkit: "not-an-array",
    components: [{ entry: "missing-id" }],
  }));
  assert.equal(malformed.ok, false);
  assert.ok(malformed.errors.some((e) => e.code === "ABILITY_SURFACE_INVALID"));
  const empty = validateAbilityManifest(base({ skills: [], contract: {} }));
  assert.ok(empty.errors.some((e) => e.code === "ABILITY_EMPTY"));
});

test("validateAbilityManifest rejects bad id/version and empty ability", () => {
  const r = validateAbilityManifest(base({ id: "Bad ID", version: "v1", skills: [] }));
  assert.equal(r.ok, false);
  const codes = r.errors.map((e) => e.code || e.entry);
  assert.ok(codes.includes("ABILITY_ID_INVALID"));
  assert.ok(codes.includes("ABILITY_VERSION_INVALID"));
  assert.ok(codes.includes("ABILITY_EMPTY"));
});

test("semver ranges select the highest compatible version", () => {
  const versions = ["1.0.0", "1.2.0", "1.2.3", "1.3.0", "2.0.0", "2.1.0-beta.1"];
  assert.equal(selectVersion(versions, "*"), "2.0.0");
  assert.equal(selectVersion(versions, "^1.0.0"), "1.3.0");
  assert.equal(selectVersion(versions, "~1.2.0"), "1.2.3");
  assert.equal(selectVersion(versions, "1.x"), "1.3.0");
  assert.equal(selectVersion(versions, ">=1.2.1 <1.3.0"), "1.2.3");
  assert.equal(selectVersion(versions, "2.1.0-beta.1"), "2.1.0-beta.1");
  assert.equal(satisfiesRange("1.2.3", "^1.2.0"), true);
  assert.equal(satisfiesRange("2.0.0", "^1.2.0"), false);
  assert.equal(compareSemver("1.3.0", "1.2.3") > 0, true);
});

test("normalizeAbilityRefs accepts strings and objects", () => {
  const r = normalizeAbilityRefs(["legal-research", { id: "legal-draft", range: "^1.0.0", channel: "canary" }]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.refs, [
    { id: "legal-research", range: "*", channel: null },
    { id: "legal-draft", range: "^1.0.0", channel: "canary" },
  ]);
  assert.equal(normalizeAbilityRefs([{ id: "Bad" }]).ok, false);
});

test("resolveAbilityBindings pins exact ranges and follows wildcard updates", () => {
  const v100 = base({ version: "1.0.0" });
  const v110 = base({ version: "1.1.0", skills: [{ name: "research", content: "更新后的检索指引" }] });
  const v200 = base({ version: "2.0.0" });
  const versionsById = { "legal-research": [v100, v110, v200] };
  const exact = resolveAbilityBindings({ bindings: [{ id: "legal-research", range: "1.0.0" }], versionsById, now: "2026-12-29T00:00:00Z" });
  assert.equal(exact.ok, true);
  assert.equal(exact.snapshot.abilities[0].version, "1.0.0");
  const caret = resolveAbilityBindings({ bindings: [{ id: "legal-research", range: "^1.0.0" }], versionsById });
  assert.equal(caret.snapshot.abilities[0].version, "1.1.0");
  const floating = resolveAbilityBindings({ bindings: ["legal-research"], versionsById, channelsById: { "legal-research": { stable: "1.0.0" } } });
  assert.equal(floating.snapshot.abilities[0].version, "1.0.0", "channel stable pins version when no range given");
  const updated = resolveAbilityBindings({ bindings: ["legal-research"], versionsById, channelsById: { "legal-research": { stable: "1.1.0" } } });
  assert.notEqual(updated.snapshot.digest, floating.snapshot.digest);
  assert.equal(updated.snapshot.abilities[0].digest, abilityDigest(v110));
});

test("resolveAbilityBindings reports missing ability", () => {
  const r = resolveAbilityBindings({ bindings: [{ id: "nope" }], versionsById: {} });
  assert.equal(r.ok, false);
  assert.match(r.errors[0].error, /not published/);
});

test("resolveAbilityBindings only selects active versions via lifecycleById", () => {
  const v100 = base({ version: "1.0.0" });
  const v110 = base({ version: "1.1.0", skills: [{ name: "research", content: "v1.1.0 检索指引" }] });
  const lifecycleById = {
    "legal-research@1.0.0": { status: "deprecated", replacedBy: { abilityId: "legal-research", version: "1.1.0" } },
  };
  const upgraded = resolveAbilityBindings({
    bindings: [{ id: "legal-research", range: "^1.0.0" }],
    versionsById: { "legal-research": [v100, v110] },
    lifecycleById,
  });
  assert.equal(upgraded.ok, true);
  assert.equal(upgraded.snapshot.abilities[0].version, "1.1.0");
  assert.equal(upgraded.snapshot.abilities[0].digest, abilityDigest(v110));

  // No active version satisfies the range: structured lifecycle error, not "no version satisfies".
  const blocked = resolveAbilityBindings({
    bindings: [{ id: "legal-research", range: "^1.0.0" }],
    versionsById: { "legal-research": [v100] },
    lifecycleById,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.errors.length, 1);
  assert.equal(blocked.errors[0].abilityId, "legal-research");
  assert.equal(blocked.errors[0].version, "1.0.0");
  assert.equal(blocked.errors[0].lifecycle.status, "deprecated");
  assert.deepEqual(blocked.errors[0].replacedBy, { abilityId: "legal-research", version: "1.1.0" });
  assert.deepEqual(blocked.errors[0].lifecycle.replacedBy, { abilityId: "legal-research", version: "1.1.0" });
  assert.match(blocked.errors[0].error, /deprecated.*legal-research@1\.1\.0/);

  for (const status of ["archived", "retired"]) {
    const r = resolveAbilityBindings({
      bindings: [{ id: "legal-research", range: "1.0.0" }],
      versionsById: { "legal-research": [v100] },
      lifecycleById: { "legal-research@1.0.0": { status, replacedBy: "legal-research@1.1.0" } },
    });
    assert.equal(r.ok, false);
    assert.equal(r.errors[0].lifecycle.status, status);
    assert.equal(r.errors[0].replacedBy, "legal-research@1.1.0");
  }

  // Channel-pinned non-active version is refused instead of silently resolved.
  const pinned = resolveAbilityBindings({
    bindings: ["legal-research"],
    versionsById: { "legal-research": [v100, v110] },
    channelsById: { "legal-research": { stable: "1.0.0" } },
    lifecycleById,
  });
  assert.equal(pinned.ok, false);
  assert.equal(pinned.errors[0].lifecycle.status, "deprecated");

  // Active versions (explicit lifecycle entry or none) still resolve.
  const active = resolveAbilityBindings({
    bindings: [{ id: "legal-research", range: "1.0.0" }],
    versionsById: { "legal-research": [v100] },
    lifecycleById: { "legal-research@1.0.0": { status: "active", replacedBy: null } },
  });
  assert.equal(active.ok, true);
  assert.equal(active.snapshot.abilities[0].version, "1.0.0");
});

test("canonicalJson is key-order independent", () => {
  assert.equal(canonicalJson({ b: 1, a: { y: 2, x: 1 } }), canonicalJson({ a: { x: 1, y: 2 }, b: 1 }));
});

test("validateAbilityManifest validates compatibility declaration", () => {
  assert.equal(validateAbilityManifest(base({ compatibility: { breaking: true, notes: "v2 contract" } })).ok, true);
  assert.equal(validateAbilityManifest(base({ compatibility: { breaking: false } })).ok, true);
  for (const bad of ["yes", { breaking: "true" }, { notes: "no flag" }, { breaking: true, notes: 7 }]) {
    const r = validateAbilityManifest(base({ compatibility: bad }));
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(r.errors.some((e) => e.entry === "compatibility" || String(e.entry || "").startsWith("compatibility.") || String(e.error).includes("compatibility")));
  }
});

test("validateAbilityManifest accepts optional compatibility declaration", () => {
  assert.deepEqual(
    validateAbilityManifest(base({ compatibility: { breaking: true, notes: "契约升级：skills 结构变化" } })),
    { ok: true, errors: [] },
  );
  assert.deepEqual(validateAbilityManifest(base({ compatibility: { breaking: false } })), { ok: true, errors: [] });
});

test("validateAbilityManifest rejects malformed compatibility declarations", () => {
  for (const compatibility of ["breaking", { breaking: "yes" }, { notes: "missing breaking" }, { breaking: true, notes: 42 }]) {
    const r = validateAbilityManifest(base({ compatibility }));
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.code === "ABILITY_COMPATIBILITY_INVALID"), JSON.stringify(compatibility));
    assert.ok(r.errors.some((e) => e.entry?.startsWith("compatibility")));
  }
});


test("diffAbilityManifests reports bump, breaking declaration, sections and warnings", () => {
  const from = base({
    version: "1.0.0",
    owner: "team-a",
    contract: { inputs: ["query"], outputs: "brief" },
    skills: [{ name: "research", content: "先核验效力，再给结论。" }],
    mcpServers: [{ registryName: "legal", allowTools: ["search", "verify"], required: false }],
    permissions: ["network:read"],
  });
  const to = base({
    version: "2.0.0",
    owner: "team-b",
    compatibility: { breaking: true, notes: "移除旧检索技能" },
    contract: { inputs: ["query", "jurisdiction"], outputs: "brief" },
    skills: [
      { name: "research", content: "先核验效力，再给结论。v2" },
      { name: "cite-check", content: "检查引证。" },
    ],
    mcpServers: [
      { registryName: "legal", allowTools: ["verify", "trace"], required: true },
      { registryName: "statute", allowTools: ["lookup"], required: true },
    ],
    permissions: ["network:read", "file:write"],
  });
  const diff = diffAbilityManifests(from, to);
  assert.equal(diff.schema, "ability-diff/1");
  assert.equal(diff.abilityId, "legal-research");
  assert.equal(diff.fromVersion, "1.0.0");
  assert.equal(diff.toVersion, "2.0.0");
  assert.equal(diff.bump, "major");
  assert.equal(diff.changed, true);
  assert.equal(diff.breaking.declared, true);
  assert.equal(diff.breaking.semverMajor, true);
  assert.equal(diff.breaking.notes, "移除旧检索技能");
  assert.deepEqual(diff.contract.fields.map((f) => f.field), ["inputs"]);
  assert.deepEqual(diff.skills.added, ["cite-check"]);
  assert.deepEqual(diff.skills.removed, []);
  assert.deepEqual(diff.skills.changed, ["research"]);
  assert.deepEqual(diff.mcpServers.added.map((s) => s.registryName), ["statute"]);
  assert.deepEqual(diff.mcpServers.changed.map((s) => ({
    name: s.registryName, added: s.allowToolsAdded, removed: s.allowToolsRemoved, requiredFrom: s.requiredFrom, requiredTo: s.requiredTo,
  })), [{ name: "legal", added: ["trace"], removed: ["search"], requiredFrom: false, requiredTo: true }]);
  assert.deepEqual(diff.permissions, { added: ["file:write"], removed: [] });
  assert.deepEqual(diff.metadata.changedFields, ["owner"]);
  const codes = diff.warnings.map((w) => w.code);
  for (const code of ["major_version_bump", "breaking_change_declared", "contract_changed", "skills_content_changed", "mcp_required_added", "permissions_added"]) {
    assert.ok(codes.includes(code), code);
  }
});

test("diffAbilityManifests treats version-only bumps as no capability diff and detects patch/minor", () => {
  const from = base({ version: "1.0.0" });
  const same = diffAbilityManifests(from, base({ version: "1.0.0" }));
  assert.equal(same.bump, "none");
  assert.equal(same.changed, false);
  assert.deepEqual(same.warnings, []);
  const patch = diffAbilityManifests(from, base({ version: "1.0.1" }));
  assert.equal(patch.bump, "patch");
  assert.equal(patch.changed, false);
  assert.deepEqual(patch.warnings, []);
  const minor = diffAbilityManifests(from, base({ version: "1.1.0", skills: [{ name: "research", content: "旧" }, { name: "extra", content: "新" }] }));
  assert.equal(minor.bump, "minor");
  assert.equal(minor.changed, true);
  assert.deepEqual(minor.skills.added, ["extra"]);
  assert.deepEqual(minor.skills.changed, ["research"]);
  assert.ok(minor.warnings.some((w) => w.code === "skills_content_changed"));
});

test("resolveAbilityBindings applies deterministic percentage rollouts only to wildcard bindings", () => {
  const v1 = base({ version: "1.0.0" });
  const v2 = base({ version: "1.1.0", description: "v2" });
  const versionsById = { "legal-research": [v1, v2] };
  const channelsById = { "legal-research": { stable: "1.0.0", canary: "1.1.0" } };
  const rolloutsById = {
    "legal-research": {
      stable: { version: "1.1.0", baselineVersion: "1.0.0", percentage: 50 },
    },
  };
  let low = null;
  let high = null;
  for (let i = 0; i < 500 && (low == null || high == null); i += 1) {
    const key = `cohort-${i}`;
    const bucket = abilityRolloutBucket({ abilityId: "legal-research", channel: "stable", cohortKey: key });
    assert.equal(bucket, abilityRolloutBucket({ abilityId: "legal-research", channel: "stable", cohortKey: key }));
    if (bucket < 50 && low == null) low = key;
    if (bucket >= 50 && high == null) high = key;
  }
  assert.ok(low && high);
  const resolve = (cohortKey, range = "*") => resolveAbilityBindings({
    bindings: [{ id: "legal-research", range, channel: "stable" }],
    versionsById,
    channelsById,
    rolloutsById,
    cohortKey,
    mode: "spawn",
  });
  const lowRes = resolve(low);
  assert.equal(lowRes.ok, true);
  assert.equal(lowRes.snapshot.abilities[0].version, "1.1.0");
  assert.equal(resolve(high).snapshot.abilities[0].version, "1.0.0");
  assert.equal(resolve(null).snapshot.abilities[0].version, "1.0.0");
  assert.equal(resolve(low, "1.0.0").snapshot.abilities[0].version, "1.0.0");

  const full = resolveAbilityBindings({
    bindings: [{ id: "legal-research", range: "*", channel: "stable" }],
    versionsById,
    channelsById,
    rolloutsById: { "legal-research": { stable: { version: "1.1.0", baselineVersion: "1.0.0", percentage: 100 } } },
    cohortKey: high,
    mode: "spawn",
  });
  assert.equal(full.snapshot.abilities[0].version, "1.1.0");

  // Deprecated rollout target is ignored and baseline remains in use.
  const retired = resolveAbilityBindings({
    bindings: [{ id: "legal-research", range: "*", channel: "stable" }],
    versionsById,
    channelsById,
    lifecycleById: { "legal-research@1.1.0": { status: "deprecated", replacedBy: { id: "legal-research", version: "2.0.0" } } },
    rolloutsById,
    cohortKey: low,
    mode: "spawn",
  });
  assert.equal(retired.snapshot.abilities[0].version, "1.0.0");
});

// ── 界面声明（bind-ability-to-dashboard · us-ability-interface-decl）──────────
//
// ability manifest 可选 surfaces / widgets / actions / ops：声明了就走
// validateAbilityInterface 四码 fail-closed，没声明就与旧 manifest 完全一样。

const ifaceBase = (iface = {}) =>
  base({
    ops: ["info-source.summary", "info-source.coverage", "info-source.refresh"],
    surfaces: ["dashboard", "entry"],
    widgets: [
      { op: "info-source.summary", type: "metric", gate: "dashboard.read" },
      { op: "info-source.coverage", type: "chart", gate: "dashboard.read" },
    ],
    actions: ["info-source.refresh"],
    ...iface,
  });

const codesOf = (r) => r.errors.map((e) => e.code);

test("interface: 合法界面声明通过 validateAbilityManifest，且 abilityInterfaceOf 只投影四个字段", () => {
  const manifest = ifaceBase();
  assert.deepEqual(validateAbilityManifest(manifest), { ok: true, errors: [] });
  assert.equal(validateAbilityInterface(manifest).ok, true);

  const iface = abilityInterfaceOf({ ...manifest, extra: "ignored", skills: manifest.skills });
  assert.deepEqual(Object.keys(iface).sort(), ["actions", "ops", "surfaces", "widgets"]);
  assert.deepEqual(iface.surfaces, ["dashboard", "entry"]);
  assert.equal(iface.widgets.length, 2);
  // 投影是拷贝，不共享引用
  iface.widgets[0].type = "text";
  assert.equal(manifest.widgets[0].type, "metric");
});

test("interface: 未声明界面的旧 manifest 行为不变（无错误、投影为 null）", () => {
  const old = base();
  assert.deepEqual(validateAbilityManifest(old), { ok: true, errors: [] });
  assert.equal(abilityInterfaceOf(old), null);
  // 只声明 ops 不算界面声明，不触发校验
  assert.equal(validateAbilityInterface(base({ ops: ["a.b"] })).ok, true);
});

test("interface: ABILITY_SURFACE_UNKNOWN — 未知 surface 与非数组 surfaces 均被拒", () => {
  const badValue = validateAbilityManifest(ifaceBase({ surfaces: ["dashboard", "phone"] }));
  assert.equal(badValue.ok, false);
  assert.ok(codesOf(badValue).includes("ABILITY_SURFACE_UNKNOWN"));
  assert.ok(badValue.errors.some((e) => e.entry === "surfaces[1]"));

  const badType = validateAbilityManifest(ifaceBase({ surfaces: "dashboard" }));
  assert.equal(badType.ok, false);
  assert.ok(codesOf(badType).includes("ABILITY_SURFACE_UNKNOWN"));
});

test("interface: ABILITY_WIDGET_TYPE_UNKNOWN — 未知 widget 类型与非数组 widgets 均被拒", () => {
  const badType = validateAbilityManifest(
    ifaceBase({ widgets: [{ op: "info-source.summary", type: "gauge" }] }),
  );
  assert.equal(badType.ok, false);
  assert.ok(codesOf(badType).includes("ABILITY_WIDGET_TYPE_UNKNOWN"));
  assert.ok(badType.errors.some((e) => e.entry === "widgets[0].type"));

  const badShape = validateAbilityManifest(ifaceBase({ widgets: "metric" }));
  assert.equal(badShape.ok, false);
  assert.ok(codesOf(badShape).includes("ABILITY_WIDGET_TYPE_UNKNOWN"));
});

test("interface: ABILITY_GATE_UNKNOWN — widget.gate 必须落在五个看板动作里", () => {
  const bad = validateAbilityManifest(
    ifaceBase({ widgets: [{ op: "info-source.summary", type: "metric", gate: "dashboard.read_all" }] }),
  );
  assert.equal(bad.ok, false);
  assert.ok(codesOf(bad).includes("ABILITY_GATE_UNKNOWN"));
  assert.ok(bad.errors.some((e) => e.entry === "widgets[0].gate"));

  // 五个合法 gate 全通过；省略 gate 也通过
  for (const gate of ["dashboard.read", "dashboard.run", "dashboard.update_self", "dashboard.publish", "dashboard.evaluate"]) {
    const ok = validateAbilityManifest(ifaceBase({ widgets: [{ op: "info-source.summary", type: "metric", gate }] }));
    assert.equal(ok.ok, true, `${gate}: ${ok.errors.map((e) => e.error).join("; ")}`);
  }
  assert.equal(
    validateAbilityManifest(ifaceBase({ widgets: [{ op: "info-source.summary", type: "metric" }] })).ok,
    true,
  );
});

test("interface: ABILITY_OP_UNRESOLVED — widget.op / action 未在 ops[] 声明，或干脆没声明 ops", () => {
  const missingOp = validateAbilityManifest(
    ifaceBase({ widgets: [{ op: "info-source.unknown", type: "metric" }] }),
  );
  assert.equal(missingOp.ok, false);
  assert.ok(codesOf(missingOp).includes("ABILITY_OP_UNRESOLVED"));

  const missingAction = validateAbilityManifest(ifaceBase({ actions: ["info-source.delete-all"] }));
  assert.equal(missingAction.ok, false);
  assert.ok(codesOf(missingAction).includes("ABILITY_OP_UNRESOLVED"));

  const noOps = validateAbilityManifest({
    ...base(),
    surfaces: ["dashboard"],
    widgets: [{ op: "info-source.summary", type: "metric" }],
  });
  assert.equal(noOps.ok, false);
  assert.ok(codesOf(noOps).includes("ABILITY_OP_UNRESOLVED"));

  const emptyOp = validateAbilityManifest(
    ifaceBase({ widgets: [{ op: "   ", type: "metric" }] }),
  );
  assert.equal(emptyOp.ok, false);
  assert.ok(codesOf(emptyOp).includes("ABILITY_OP_UNRESOLVED"));
});


test("presentation: 合法的人类视图提示通过校验，且不改变机器语义", () => {
  const manifest = base({
    presentation: {
      title: "对话",
      tagline: "一句话说清能帮你做什么",
      audience: ["所有人", "团队协作者"],
      highlights: ["列出并整理会话", "导出关键对话"],
      scenarios: [
        { title: "接着上次继续", description: "调出旧会话继续推进。", prompt: "帮我继续上次关于 Tide 的讨论。" },
      ],
      preview: "chat",
      i18n: {
        en: {
          tagline: "What this ability helps you do",
          highlights: ["List and organize sessions"],
          scenarios: [{ title: "Continue where you left off", prompt: "Continue the Tide discussion." }],
        },
      },
    },
  });
  const result = validateAbilityManifest(manifest);
  assert.equal(result.ok, true, result.errors.map((e) => e.error).join("; "));
  // 机器视图字段原样保留
  assert.equal(manifest.schema, "ability/1");
  assert.equal(manifest.skills.length, 1);
});

test("presentation: 非法 preview / 场景 / 语言块 fail-closed", () => {
  const badPreview = validateAbilityPresentation({ preview: "video" });
  assert.equal(badPreview.ok, false);
  assert.ok(badPreview.errors.some((e) => e.code === "ABILITY_PRESENTATION_INVALID" && e.entry === "presentation.preview"));

  const badScenario = validateAbilityPresentation({ scenarios: [{ description: "没有标题" }] });
  assert.equal(badScenario.ok, false);
  assert.ok(badScenario.errors.some((e) => e.entry === "presentation.scenarios[0].title"));

  const badLocale = validateAbilityPresentation({ i18n: { EN: { tagline: "upper-case tag" } } });
  assert.equal(badLocale.ok, false);
  assert.ok(badLocale.errors.some((e) => e.entry === "presentation.i18n.EN"));

  const emptyTagline = validateAbilityPresentation({ tagline: "   " });
  assert.equal(emptyTagline.ok, false);
  assert.ok(emptyTagline.errors.some((e) => e.entry === "presentation.tagline"));

  const longTitle = validateAbilityPresentation({ title: "长".repeat(161) });
  assert.equal(longTitle.ok, false);
  assert.ok(longTitle.errors.some((e) => e.entry === "presentation.title"));
});
