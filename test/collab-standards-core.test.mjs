// 长期标准目录纯核心：确定性扫描、内容寻址版本、审批权限与草稿归一化。
// Run: node --test test/collab-standards-core.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  COLLAB_STANDARDS_SCHEMA,
  CollabStandardError,
  authorizeStandardApproval,
  normalizeRevisionDraft,
  refreshStandardsCatalog,
  scanStandardFiles,
  sha256Hex,
  versionFromHash,
} from "../lib/collab-standards.js";

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "collab-standards-"));
  const root = path.join(base, "repo");
  const constraints = path.join(base, "constraints");
  const write = (rel, text, under = root) => {
    const abs = path.join(under, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  };
  write("product-blueprints/alpha.yaml", [
    "id: alpha",
    "title: Alpha 蓝图",
    "owner: blueprint-owner",
    "appliesTo: [work-narrative]",
    "status: effective",
    "version: 2",
    "stories: []",
    "",
  ].join("\n"));
  write("openspec/specs/foo/spec.md", "# Foo Spec\n\nRequirement A\n");
  write("constraint.md", "# 工作区约束\n\n- 约束一\n", constraints);
  write("skills/bar/SKILL.md", "---\ntitle: Bar Skill\nowner: skill-owner\n---\n\n# Bar\n");
  write("packs/pack-a/skills/tool/SKILL.md", "# Tool Skill\n\nBody\n");
  write("rubrics/default/rubric.md", "# Rubric\n\n## Score\n");
  return { base, root, constraints };
}

test("scanStandardFiles: 确定性扫描 + 内容寻址版本 + 来源/owner/appliesTo", () => {
  const { base, root, constraints } = makeFixture();
  try {
    const first = scanStandardFiles({ root, constraintsDir: constraints });
    const second = scanStandardFiles({ root, constraintsDir: constraints });
    assert.deepEqual(first, second, "两次扫描未变化文件应字节一致");
    const ids = first.map((d) => d.id);
    assert.deepEqual(ids, [
      "blueprint:alpha",
      "constraint:constraint",
      "rubric:default/rubric",
      "skill:bar",
      "skill:pack:pack-a:tool",
      "spec:foo",
    ]);
    for (const d of first) {
      assert.equal(d.schema, COLLAB_STANDARDS_SCHEMA);
      assert.equal(d.version, versionFromHash(sha256Hex(d.content)));
      assert.match(d.contentHash, /^[0-9a-f]{64}$/);
      assert.ok(d.title);
      assert.ok(d.owner);
      assert.ok(d.appliesTo.length >= 1);
      assert.ok(d.sourceRef);
    }
    const blueprint = first.find((d) => d.id === "blueprint:alpha");
    assert.equal(blueprint.kind, "blueprint");
    assert.equal(blueprint.title, "Alpha 蓝图");
    assert.equal(blueprint.owner, "blueprint-owner");
    assert.deepEqual(blueprint.appliesTo, ["work-narrative"]);
    assert.equal(blueprint.declaredVersion, "2");
    assert.equal(blueprint.metadata.declaredVersion, "2");
    const skill = first.find((d) => d.id === "skill:bar");
    assert.equal(skill.title, "Bar Skill");
    assert.equal(skill.owner, "skill-owner");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("scanStandardFiles: 内容变更改变 hash 与 version", () => {
  const { base, root, constraints } = makeFixture();
  try {
    const before = scanStandardFiles({ root, constraintsDir: constraints }).find((d) => d.id === "spec:foo");
    fs.writeFileSync(path.join(root, "openspec/specs/foo/spec.md"), "# Foo Spec\n\nRequirement A + B\n");
    const after = scanStandardFiles({ root, constraintsDir: constraints }).find((d) => d.id === "spec:foo");
    assert.notEqual(after.contentHash, before.contentHash);
    assert.notEqual(after.version, before.version);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("scanStandardFiles: 重复 id 具名拒收", () => {
  const { base, root, constraints } = makeFixture();
  try {
    fs.writeFileSync(path.join(root, "product-blueprints/alpha.yml"), "title: duplicate\n");
    assert.throws(
      () => scanStandardFiles({ root, constraintsDir: constraints }),
      (err) => err instanceof CollabStandardError && err.code === "COLLAB_STANDARD_DUPLICATE",
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("authorizeStandardApproval: owner 直接允许，其他需要 RBAC allow，否则 fail-closed", () => {
  const standard = { id: "blueprint:alpha", owner: "blueprint-owner" };
  const owner = authorizeStandardApproval({ standard, actor: "blueprint-owner" });
  assert.equal(owner.allowed, true);
  assert.equal(owner.reason, "owner");

  assert.throws(
    () => authorizeStandardApproval({ standard, actor: null }),
    (err) => err instanceof CollabStandardError && err.code === "COLLAB_STANDARD_APPROVER_REQUIRED",
  );

  assert.throws(
    () => authorizeStandardApproval({ standard, actor: { kind: "agent", id: "impl" }, policies: [] }),
    (err) => err instanceof CollabStandardError && err.code === "COLLAB_STANDARD_APPROVAL_FORBIDDEN",
  );

  const policy = {
    id: "allow-implementer-update",
    principal: { kind: "agent", id: "impl" },
    resource: "standard:blueprint:alpha",
    actions: ["update"],
    effect: "allow",
    mode: "enforce",
  };
  const allowed = authorizeStandardApproval({
    standard,
    actor: { kind: "agent", id: "impl" },
    policies: [policy],
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.policyId, "allow-implementer-update");

  assert.throws(
    () => authorizeStandardApproval({
      standard,
      actor: { kind: "agent", id: "impl" },
      policies: [{ ...policy, effect: "deny" }],
    }),
    (err) => err instanceof CollabStandardError && err.code === "COLLAB_STANDARD_APPROVAL_FORBIDDEN",
  );
});

test("normalizeRevisionDraft: 默认版本来自内容哈希，缺内容/提交人具名拒收", () => {
  const standard = { id: "blueprint:alpha", activeVersion: "sha256:old" };
  const draft = normalizeRevisionDraft({
    standard,
    content: "# 修订\n",
    submittedBy: "alice",
    reason: "  补全边界  ",
  });
  assert.equal(draft.standardId, "blueprint:alpha");
  assert.equal(draft.baseVersion, "sha256:old");
  assert.equal(draft.proposedVersion, versionFromHash(sha256Hex("# 修订\n")));
  assert.equal(draft.submittedBy, "alice");
  assert.equal(draft.reason, "补全边界");

  assert.throws(
    () => normalizeRevisionDraft({ standard, content: "  ", submittedBy: "alice" }),
    (err) => err instanceof CollabStandardError && err.code === "COLLAB_STANDARD_INVALID",
  );
  assert.throws(
    () => normalizeRevisionDraft({ standard, content: "x" }),
    (err) => err instanceof CollabStandardError && err.code === "COLLAB_STANDARD_INVALID",
  );
});

test("refreshStandardsCatalog: 遍历描述符并汇总变化", async () => {
  const { base, root, constraints } = makeFixture();
  try {
    const descriptors = scanStandardFiles({ root, constraintsDir: constraints });
    const calls = [];
    const store = {
      ensureSchema: async () => {},
      recordScannedStandard: async (d, opts) => {
        calls.push({ id: d.id, hasNarrative: Boolean(opts.narrativeStore), now: opts.now });
        const created = d.id === "blueprint:alpha";
        return {
          changed: created,
          created,
          versionAdded: created,
          previousVersion: created ? null : d.version,
        };
      },
    };
    const narrativeStore = { marker: true };
    const summary = await refreshStandardsCatalog({
      store,
      descriptors,
      now: 1700000000000,
      narrativeStore,
    });
    assert.equal(summary.schema, "collab-standards-refresh/1");
    assert.equal(summary.scanned, descriptors.length);
    assert.equal(summary.created, 1);
    assert.equal(summary.changed, 1);
    assert.equal(summary.unchanged, descriptors.length - 1);
    assert.equal(summary.versionsAdded, 1);
    assert.equal(summary.changes.length, 1);
    assert.equal(summary.changes[0].id, "blueprint:alpha");
    assert.equal(calls.length, descriptors.length);
    assert.ok(calls.every((c) => c.hasNarrative && c.now === 1700000000000));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});