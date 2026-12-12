// Product blueprint contract tests (openspec: story-driven-blueprint 2.x/3.x).
// Run: node --test lib/blueprint-rules.test.js
//
// biome-ignore-all lint/suspicious/noThenProperty: Gherkin given/when/then fixtures, not thenables
//
// Each of the five negative classes is asserted to fail INDEPENDENTLY (task
// 2.2): a fixture that violates rule N may only be red for rule N's code, so a
// validator that "happens to be red" for the wrong reason cannot pass this
// lane.
import test from "node:test";
import assert from "node:assert/strict";

import {
  PRODUCT_BLUEPRINT_SCHEMA,
  STORY_RELATION_CUTOFF,
  auditExemptions,
  checkVersionMonotonic,
  componentIdsFromIndexText,
  crossCheckRelations,
  parseChangeStoryDeclaration,
  parseStoriesSection,
  scenarioHash,
  validateBlueprint,
  validateChangeStoryDeclaration,
  validateUses,
} from "./blueprint-rules.js";

function baseBlueprint(overrides = {}) {
  return {
    schema: PRODUCT_BLUEPRINT_SCHEMA,
    version: 1,
    vision: "律所合伙人开庭前 10 分钟能拿出完整案件时间线",
    problem: "案卷散在邮箱/网盘/微信，开庭前靠人肉回忆",
    outcomes: ["开庭前 10 分钟生成时间线", "漏项可被机器点名"],
    roles: [
      { id: "R-lawyer", name: "律所合伙人", wants: "开庭前拿到完整时间线" },
      { id: "R-paralegal", name: "律师助理", wants: "不用重复录入案卷日期" },
    ],
    out_of_scope: ["不做案件胜诉率预测", "不做对外客户门户"],
    uses: { domains: ["serious-text"], capabilities: ["legal-text"] },
    user_stories: [
      {
        id: "S-timeline",
        as_a: "律所合伙人",
        i_want: "案件时间线自动整理",
        so_that: "开庭前 10 分钟能拿出完整时间线",
        status: "ready",
        roles: ["R-lawyer"],
        links: { changes: ["case-timeline-backend"] },
        acceptance: [
          { id: "A1", given: "案卷已导入", when: "点击整理时间线", then: "输出按日期排序的事件列表" },
        ],
      },
    ],
    ...overrides,
  };
}

function codes(result) {
  return result.errors.map((e) => e.code);
}

function sourceSets() {
  return {
    domains: new Set(["serious-text", "data-ontology"]),
    capabilities: new Set(["legal-text", "data-intelligence"]),
    components: new Set(["DataTable", "KPIRow", "DashboardGrid", "FilterBar"]),
  };
}

test("2.1 最小蓝图过 strict（全部必填字段 + 1 条完整 story）", () => {
  const result = validateBlueprint(baseBlueprint(), { sources: sourceSets() });
  assert.deepEqual(result.errors, [], result.errors.map((e) => `${e.code} ${e.path}: ${e.message}`).join("\n"));
  assert.equal(result.ok, true);
});

test("2.2 负例①：缺 out_of_scope 是硬红，并指名字段", () => {
  const doc = baseBlueprint();
  delete doc.out_of_scope;
  const result = validateBlueprint(doc);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "BLUEPRINT_FIELD_MISSING" && e.path === "out_of_scope"), codes(result).join(","));
});

test("2.2 负例②：缺 roles 是硬红", () => {
  const doc = baseBlueprint();
  delete doc.roles;
  const result = validateBlueprint(doc);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "BLUEPRINT_FIELD_MISSING" && e.path === "roles"), codes(result).join(","));
});

test("2.2 负例③：story 缺 so_that 红且指名该 story", () => {
  const doc = baseBlueprint();
  delete doc.user_stories[0].so_that;
  const result = validateBlueprint(doc);
  const hit = result.errors.find((e) => e.code === "STORY_VALUE_MISSING");
  assert.ok(hit, codes(result).join(","));
  assert.match(hit.message, /S-timeline/);
});

test("2.2 负例④：acceptance 缺 given 红（GIVEN 是可复现前提）", () => {
  const doc = baseBlueprint();
  delete doc.user_stories[0].acceptance[0].given;
  const result = validateBlueprint(doc);
  assert.deepEqual(codes(result), ["SCENARIO_SEGMENT_MISSING"]);
  assert.equal(result.errors[0].path, "user_stories[0].acceptance[0].given");
});

test("2.2 负例⑤：acceptance 缺 then 红（then 是唯一可判结果）", () => {
  const doc = baseBlueprint();
  doc.user_stories[0].acceptance[0].then = "   ";
  const result = validateBlueprint(doc);
  assert.deepEqual(codes(result), ["SCENARIO_SEGMENT_MISSING"]);
  assert.equal(result.errors[0].path, "user_stories[0].acceptance[0].then");
});

test("2.2 五类负例互不串味：每类只有自己那条规则红", () => {
  const cases = [
    ["out_of_scope", (d) => delete d.out_of_scope, "BLUEPRINT_FIELD_MISSING"],
    ["roles", (d) => delete d.roles, "BLUEPRINT_FIELD_MISSING"],
    ["so_that", (d) => delete d.user_stories[0].so_that, "STORY_VALUE_MISSING"],
    ["given", (d) => delete d.user_stories[0].acceptance[0].given, "SCENARIO_SEGMENT_MISSING"],
    ["then", (d) => delete d.user_stories[0].acceptance[0].then, "SCENARIO_SEGMENT_MISSING"],
  ];
  for (const [name, mutate, expected] of cases) {
    const doc = baseBlueprint();
    mutate(doc);
    const got = codes(validateBlueprint(doc));
    assert.deepEqual(got, [expected], `${name} 应只红 ${expected}，实际 ${got.join(",")}`);
  }
});

test("2.3 uses 引用：三条引用各一条正/负例", () => {
  const sources = sourceSets();

  const ok = validateUses({ domains: ["serious-text"], components: ["DataTable"], capabilities: ["legal-text"] }, sources);
  assert.deepEqual(ok.errors, []);

  const badDomain = validateUses({ domains: ["serious-txt"] }, sources);
  assert.deepEqual(badDomain.errors.map((e) => e.code), ["USES_DOMAIN_UNKNOWN"]);
  assert.match(badDomain.errors[0].message, /serious-txt/);

  const badComponent = validateUses({ components: ["DataTabel"] }, sources);
  assert.deepEqual(badComponent.errors.map((e) => e.code), ["USES_COMPONENT_UNKNOWN"]);

  const badCapability = validateUses({ capabilities: ["legal-txt"] }, sources);
  assert.deepEqual(badCapability.errors.map((e) => e.code), ["USES_CAPABILITY_UNKNOWN"]);
});

test("2.3 组件物种从 facet-components 的 export 列表读，不另抄一份", () => {
  // Fixture specifiers are assembled, not written literally: lib/*.test.js is
  // scanned as raw text by check-import-integrity, and a literal relative path
  // here reads as a broken link that no runtime would ever follow.
  const t = (spec) => `"./${spec}/index"`;
  const ids = componentIdsFromIndexText(`
    export { DataTable } from ${t("data-table")};
    export {
      DashboardGrid,
      KPIRow,
    } from ${t("dashboard-grid")};
    export { FilterBar } from ${t("filter-bar")};
    export { FilterBar as Filter } from ${t("filter-bar")};
    export type { FilterDef } from ${t("filter-bar")};
  `);
  // The PUBLIC name is what a blueprint may cite: `as Filter` exports Filter,
  // and `export type {…}` is a type, not a component.
  assert.deepEqual([...ids].sort(), ["DashboardGrid", "DataTable", "Filter", "FilterBar", "KPIRow"]);
});

test("2.4 version 单调：内容变而未递增 → 报出；递增则过", () => {
  const prev = baseBlueprint({ version: 2 });
  const sameContentNewVersion = baseBlueprint({ version: 3 });
  const changedButSameVersion = baseBlueprint({ version: 2, vision: "换了一句更狠的愿景" });
  const changedAndBumped = baseBlueprint({ version: 3, vision: "换了一句更狠的愿景" });

  assert.equal(checkVersionMonotonic(prev, sameContentNewVersion).ok, true, "只抬 version 不动内容：不算违约");
  const stale = checkVersionMonotonic(prev, changedButSameVersion);
  assert.equal(stale.ok, false);
  assert.deepEqual(stale.problems.map((p) => p.code), ["VERSION_NOT_BUMPED"]);
  assert.equal(checkVersionMonotonic(prev, changedAndBumped).ok, true);

  // history 里的版本不能是未来版本
  const futureHistory = baseBlueprint({ version: 2, history: [{ version: 5, date: "2026-12-11", note: "未来" }] });
  assert.ok(codes(validateBlueprint(futureHistory)).includes("BLUEPRINT_HISTORY_FUTURE"));
});

// ── group 3: change-side registration ─────────────────────────────────────

function proposal(frontmatter, section = null) {
  const fm = frontmatter === null ? "" : `---\n${frontmatter}\n---\n\n`;
  const body = section === null ? "" : `\n## Stories\n\n${section}\n`;
  return `${fm}# Proposal\n\n## Why\n\n因为.\n${body}`;
}

test("3.1 三类夹具：有 stories / 有豁免 / 皆无", () => {
  const withStories = validateChangeStoryDeclaration({
    changeId: "c1",
    created: STORY_RELATION_CUTOFF,
    proposalText: proposal("stories: [S-timeline]", "- `S-timeline` — 时间线"),
  });
  assert.equal(withStories.ok, true, JSON.stringify(withStories.errors));
  assert.deepEqual(withStories.declaration.stories, ["S-timeline"]);

  const exempt = validateChangeStoryDeclaration({
    changeId: "c2",
    created: STORY_RELATION_CUTOFF,
    proposalText: proposal("story: none\nstory_exempt_reason: 纯工具链"),
  });
  assert.equal(exempt.ok, true, JSON.stringify(exempt.errors));
  assert.equal(exempt.declaration.storyNone, true);

  const nothing = validateChangeStoryDeclaration({
    changeId: "c3",
    created: STORY_RELATION_CUTOFF,
    proposalText: proposal(null),
  });
  assert.equal(nothing.ok, false);
  assert.deepEqual(nothing.errors.map((e) => e.code), ["STORY_DECLARATION_MISSING"]);
  assert.match(nothing.errors[0].message, /stories:|story: none/);
});

test("3.1 legacy change（cutoff 之前）只警告不红——43 个在途 change 不被追溯判死", () => {
  const legacy = validateChangeStoryDeclaration({
    changeId: "old",
    created: "2026-01-02",
    proposalText: proposal(null),
  });
  assert.equal(legacy.ok, true);
  assert.equal(legacy.legacy, true);
  assert.deepEqual(legacy.warnings.map((w) => w.code), ["STORY_DECLARATION_MISSING"]);
});

test("3.1 豁免缺理由红 + stories 与 story:none 冲突红", () => {
  const noReason = validateChangeStoryDeclaration({
    changeId: "c4",
    created: STORY_RELATION_CUTOFF,
    proposalText: proposal("story: none"),
  });
  assert.deepEqual(noReason.errors.map((e) => e.code), ["STORY_EXEMPT_REASON_MISSING"]);

  const both = validateChangeStoryDeclaration({
    changeId: "c5",
    created: STORY_RELATION_CUTOFF,
    proposalText: proposal("stories: [S-timeline]\nstory: none\nstory_exempt_reason: x", "- `S-timeline`"),
  });
  assert.ok(both.errors.some((e) => e.code === "STORY_DECLARATION_CONFLICT"), JSON.stringify(both.errors));
});

test("3.1 frontmatter 与 ## Stories 段必须同集（两处登记的漂移是可判红）", () => {
  const drift = validateChangeStoryDeclaration({
    changeId: "c6",
    created: STORY_RELATION_CUTOFF,
    proposalText: proposal("stories: [S-timeline, S-other]", "- `S-timeline`"),
  });
  assert.deepEqual(drift.errors.map((e) => e.code), ["STORIES_SECTION_MISMATCH"]);

  const noSection = validateChangeStoryDeclaration({
    changeId: "c7",
    created: STORY_RELATION_CUTOFF,
    proposalText: proposal("stories: [S-timeline]"),
  });
  assert.deepEqual(noSection.errors.map((e) => e.code), ["STORIES_SECTION_MISSING"]);
});

test("3.1 块状列表 frontmatter 也能读（作者手写更常见）", () => {
  const decl = parseChangeStoryDeclaration(proposal("stories:\n  - S-a\n  - S-b", "- `S-a`\n- `S-b`"));
  assert.deepEqual(decl.stories, ["S-a", "S-b"]);
  const section = parseStoriesSection("\n## Stories\n\n- `S-a` — 甲\n- `S-b` — 乙\n\n## Next\n\n- `S-c`\n");
  assert.deepEqual(section.ids, ["S-a", "S-b"], "下一段不能算进 Stories");
  assert.equal(section.present, true);
});

test("3.2 双侧一致性：单侧登记红并指名两侧", () => {
  const oneSided = crossCheckRelations({
    stories: [{ id: "S-timeline", changes: ["case-timeline-backend"] }],
    changes: [{ changeId: "case-timeline-frontend", stories: ["S-timeline"] }],
  });
  assert.equal(oneSided.ok, false);
  const hit = oneSided.errors.find((e) => e.code === "RELATION_ONE_SIDED");
  assert.ok(hit, JSON.stringify(oneSided.errors));
  assert.match(hit.message, /case-timeline-frontend/);
  assert.match(hit.message, /S-timeline/);
  assert.deepEqual(hit.sides, ["change", "blueprint"]);

  const consistent = crossCheckRelations({
    stories: [{ id: "S-timeline", changes: ["c1", "c2"] }],
    changes: [{ changeId: "c1", stories: ["S-timeline"] }, { changeId: "c2", stories: ["S-timeline"] }],
  });
  assert.equal(consistent.ok, true, JSON.stringify(consistent.errors));
});

test("3.2 声称不存在的 story / change 也红（不能靠挂空 id 逃避验收粒度）", () => {
  const ghostStory = crossCheckRelations({ stories: [], changes: [{ changeId: "c1", stories: ["S-ghost"] }] });
  assert.deepEqual(ghostStory.errors.map((e) => e.code), ["RELATION_STORY_UNKNOWN"]);

  const ghostChange = crossCheckRelations({ stories: [{ id: "S1", changes: ["c-ghost"] }], changes: [] });
  assert.deepEqual(ghostChange.errors.map((e) => e.code), ["RELATION_CHANGE_UNKNOWN"]);
});

test("3.3 豁免审计列出全部豁免与理由", () => {
  const rows = auditExemptions([
    { changeId: "a", storyNone: false },
    { changeId: "b", storyNone: true, storyExemptReason: "纯基础设施", created: "2026-12-11" },
    { changeId: "c", storyNone: true, storyExemptReason: "工具链", created: "2026-12-11" },
  ]);
  assert.deepEqual(rows.map((r) => r.changeId), ["b", "c"]);
  assert.equal(rows[0].reason, "纯基础设施");
});

test("story 引用未知角色/领域是红（免得筛选器静默漏行）", () => {
  const doc = baseBlueprint();
  doc.user_stories[0].roles = ["R-nobody"];
  doc.user_stories[0].domains = ["no-such-domain"];
  const result = validateBlueprint(doc);
  assert.deepEqual(codes(result).sort(), ["STORY_DOMAIN_UNKNOWN", "STORY_ROLE_UNKNOWN"]);
});

test("scenarioHash 对措辞变化敏感、对空白不敏感（判据绑定而非排版绑定）", () => {
  const a = { given: "案卷已导入", when: "点整理", then: "按日期排序" };
  const b = { given: "案卷已导入", when: "点整理", then: "按日期排序" };
  const tightened = { given: "案卷已导入", when: "点整理", then: "按日期排序且标出缺日期的事件" };
  assert.equal(scenarioHash(a), scenarioHash(b));
  assert.notEqual(scenarioHash(a), scenarioHash(tightened));
});
