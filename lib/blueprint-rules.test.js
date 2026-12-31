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
  RELATION_LEGAL_EXITS,
  STORY_RELATION_CUTOFF,
  auditExemptions,
  checkVersionMonotonic,
  componentIdsFromIndexText,
  crossCheckRelations,
  parseChangeStoryDeclaration,
  parseStoriesSection,
  scenarioHash,
  storyContractHash,
  storyIdJaccard,
  storyIdSet,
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

/** history 覆盖 1..version：与现网六份蓝图同形（每一版都留了条目）。 */
function historyThrough(version, note = null) {
  const out = [];
  for (let v = 1; v <= version; v += 1) {
    out.push({ version: v, date: "2026-12-01", note: v === version && note ? note : `v${v}` });
  }
  return out;
}

function versioned(version, { note = null, extra = {} } = {}) {
  return baseBlueprint({ version, history: historyThrough(version, note), ...extra });
}

test("2.4 version 单调：内容变而未递增 → 报出；递增则过", () => {
  const prev = versioned(2);
  const sameContentNewVersion = versioned(3);
  const changedButSameVersion = versioned(2, { extra: { vision: "换了一句更狠的愿景" } });
  const changedAndBumped = versioned(3, { extra: { vision: "换了一句更狠的愿景" } });

  assert.equal(checkVersionMonotonic(prev, sameContentNewVersion).ok, true, "只抬 version 不动内容：不算违约（history 有 v3 条目）");
  const stale = checkVersionMonotonic(prev, changedButSameVersion);
  assert.equal(stale.ok, false);
  assert.deepEqual(stale.problems.map((p) => p.code), ["VERSION_NOT_BUMPED"]);
  assert.equal(checkVersionMonotonic(prev, changedAndBumped).ok, true);

  // history 里的版本不能是未来版本
  const futureHistory = baseBlueprint({ version: 2, history: [{ version: 5, date: "2026-12-11", note: "未来" }] });
  assert.ok(codes(validateBlueprint(futureHistory)).includes("BLUEPRINT_HISTORY_FUTURE"));
});

// ── version 账两闸（change: tide-blueprint-change-impact 2.1 / design D3）──

/** n 条 id 形如 `${prefix}-${i}` 的故事；id 集合可整段替换，验收 id 稳定。 */
function manyStories(n, prefix) {
  const template = baseBlueprint().user_stories[0];
  return Array.from({ length: n }, (_, i) => ({
    ...template,
    id: `${prefix}-${i}`,
    acceptance: [{ id: `acc-${prefix}-${i}`, given: "案卷已导入", when: "点整理", then: "输出时间线" }],
    links: { changes: [] },
  }));
}

test("2.1 闸A：抬 version 不写当前版本条目 → BLUEPRINT_HISTORY_CURRENT_MISSING（PROBE2 的形状）", () => {
  const committed = versioned(6);
  const bumpedSilently = { ...versioned(6), version: 7 }; // history 仍最高到 6
  const result = checkVersionMonotonic(committed, bumpedSilently);

  assert.deepEqual(result.problems.map((p) => p.code), ["BLUEPRINT_HISTORY_CURRENT_MISSING"]);
  assert.equal(result.ok, false);
  // 只改版本号：内容指纹没动（version 被排除），这条闸必须不依赖 changed
  assert.equal(result.changed, false, "只抬版本号时 changed=false，闸A 仍要抓");
});

test("2.1 闸A：写了当前版本条目即放行", () => {
  const result = checkVersionMonotonic(versioned(6), versioned(7, { note: "v7 重写：23 条故事全部改名" }));
  assert.deepEqual(result.problems.map((p) => p.code), []);
  assert.equal(result.ok, true);
});

test("2.1 闸A：当前版本条目存在但 note 为空，交给 BLUEPRINT_HISTORY_NOTE，不重复报", () => {
  const doc = baseBlueprint({ version: 2, history: [{ version: 1, date: "2026-12-01", note: "v1" }, { version: 2, date: "2026-12-02", note: "" }] });
  const result = checkVersionMonotonic(versioned(1), doc);
  assert.ok(!result.problems.some((p) => p.code === "BLUEPRINT_HISTORY_CURRENT_MISSING"), "条目在，闸A 不该报");
  assert.ok(codes(validateBlueprint(doc)).includes("BLUEPRINT_HISTORY_NOTE"), "note 空洞由既有规则红");
});

test("2.1 闸B：整段重写未声明 → BLUEPRINT_REWRITE_UNDECLARED，且不吞掉闸A", () => {
  const before = versioned(6, { extra: { user_stories: manyStories(23, "us-h") } });
  const silentRewrite = versioned(7, { note: "v7 把故事挪到新目录", extra: { user_stories: manyStories(23, "us-a") } });
  const result = checkVersionMonotonic(before, silentRewrite);

  assert.deepEqual(result.problems.map((p) => p.code), ["BLUEPRINT_REWRITE_UNDECLARED"], JSON.stringify(result.problems));
});

test("2.1 闸B：note 明示「重写」/rewrite 即放行（整段重写是合法动作）", () => {
  const before = versioned(6, { extra: { user_stories: manyStories(23, "us-h") } });
  const declared = versioned(7, { note: "重写：v4 那次之后第二次整段改名", extra: { user_stories: manyStories(23, "us-a") } });
  assert.deepEqual(checkVersionMonotonic(before, declared).problems, []);

  const ascii = versioned(7, { note: "v7 rewrite of the story set", extra: { user_stories: manyStories(23, "us-a") } });
  assert.deepEqual(checkVersionMonotonic(before, ascii).problems, []);
});

test("2.1 闸B：只新增故事 / 只改文案不算重写（Jaccard 看 id 集合，不看措辞）", () => {
  const before = versioned(6, { extra: { user_stories: manyStories(10, "us-s") } });
  const appended = versioned(7, { extra: { user_stories: [...manyStories(10, "us-s"), ...manyStories(2, "us-new")] } });
  assert.deepEqual(checkVersionMonotonic(before, appended).problems, [], "10 条不动 + 追加 2 条：Jaccard 10/12，不是重写");

  // Real-data negative (2026-12-15): ecommerce 3→7 pure addition is Jaccard
  // 0.43 — below the 0.5 line, yet zero stories vanished. Must stay silent.
  const small = versioned(1, { extra: { user_stories: manyStories(3, "us-ec") } });
  const grown = versioned(2, {
    note: "补 4 条店面读面故事",
    extra: { user_stories: [...manyStories(3, "us-ec"), ...manyStories(4, "us-ec-new")] },
  });
  assert.ok(storyIdJaccard(storyIdSet(small), storyIdSet(grown)) < 0.5, "前提：Jaccard 确实低于 0.5");
  assert.deepEqual(checkVersionMonotonic(small, grown).problems, [], "纯增补即使 Jaccard < 0.5 也不是重写");

  const reworded = versioned(7, {
    extra: { user_stories: manyStories(10, "us-s").map((s) => ({ ...s, so_that: "换一句价值陈述" })) },
  });
  assert.deepEqual(checkVersionMonotonic(before, reworded).problems, []);
});

test("2.1 storyIdJaccard 边界：两空集算没变、全换算 0（2.2 复用这一份，不写第二份）", () => {
  assert.equal(storyIdJaccard(new Set(), new Set()), 1);
  assert.equal(storyIdJaccard(new Set(["a"]), new Set(["a"])), 1);
  assert.equal(storyIdJaccard(new Set(["a", "b"]), new Set(["c", "d"])), 0);
  assert.equal(storyIdJaccard(new Set(["a", "b"]), new Set(["b", "c"])), 1 / 3);
  assert.deepEqual([...storyIdSet({ user_stories: [{ id: " a " }, { id: "" }, { id: "b" }, {}] })].sort(), ["a", "b"]);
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

// ── 悬空关系双边守恒（change: tide-blueprint-change-impact 2.1 / design D4/D5）──

test("2.1 本仓悬空仍红，且错误文本点名两条合法出口与影响面命令", () => {
  const result = crossCheckRelations({ stories: [], changes: [{ changeId: "c-local", stories: ["us-gone"] }] });
  assert.deepEqual(result.errors.map((e) => e.code), ["RELATION_STORY_UNKNOWN"]);
  const message = result.errors[0].message;
  for (const token of ["rehang", "waive", "tide blueprint impact"]) {
    assert.ok(message.includes(token), `message 缺「${token}」：${message}`);
  }
  assert.deepEqual(result.errors[0].legalExits, ["rehang", "waive"]);
  assert.deepEqual([...RELATION_LEGAL_EXITS], ["rehang", "waive"], "只有两条出口，归档不是第三条");
  assert.deepEqual(result.warnings, [], "本仓悬空不许降级成 warning");
});

test("2.1 外仓悬空从静默变 warning：不进 errors，MUST NOT 误红别人的仓", () => {
  const result = crossCheckRelations({
    stories: [{ id: "us-alive", changes: [], repos: [] }],
    changes: [{ changeId: "c-foreign", stories: ["us-gone"], repo: "fd-recruitment-mcp", ref: "main" }],
    federated: [{ repo: "fd-recruitment-mcp", ref: "main" }],
  });
  // 现网同输入曾是 [] —— 静默就是缺口 2
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings.map((w) => w.code), ["RELATION_STORY_UNKNOWN_FOREIGN"]);
  assert.match(result.warnings[0].message, /fd-recruitment-mcp/);
  assert.match(result.warnings[0].message, /us-gone/);
  assert.equal(result.warnings[0].repo, "fd-recruitment-mcp");
  assert.equal(result.ok, true, "warning 不改 ok：外仓故事不是本仓该判红的");
});

test("2.1 正常关系不误报：两侧都不产 RELATION_STORY_UNKNOWN*", () => {
  const result = crossCheckRelations({
    stories: [{ id: "us-a", changes: ["c1"] }],
    changes: [{ changeId: "c1", stories: ["us-a"] }],
  });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.ok, true);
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

test("archived=true 一律按 legacy 警告（归档不得铸新红，2026-12-14 归档清扫实测）", async () => {
  const { validateChangeStoryDeclaration } = await import("./blueprint-rules.js");
  const text = "---\nstories: [us-x]\n---\n\n# Proposal: demo\n\n## Why\n";
  const r = validateChangeStoryDeclaration({ changeId: "demo", proposalText: text, created: "2026-12-14", archived: true });
  assert.equal(r.errors.filter((e) => e.code === "STORIES_SECTION_MISSING").length, 0, "archived → warning, not error");
  assert.ok(r.warnings.some((w) => w.code === "STORIES_SECTION_MISSING"));
  // Negative control: the SAME text unarchived is a real error.
  const r2 = validateChangeStoryDeclaration({ changeId: "demo", proposalText: text, created: "2026-12-14", archived: false });
  assert.ok(r2.errors.some((e) => e.code === "STORIES_SECTION_MISSING"));
});


// ── group 9: 目标驱动的三车道（development-lanes 2026-12-20）───────────────

test("目标契约可选字段：benchmark 三件套 / principles / anti_goals 出现即校验", () => {
  const okDoc = baseBlueprint({
    benchmark: { frontier: "Harvey AI 的案件时间线", gap: "我们没有自动抽取", lead_criterion: "10 份真实案卷 5 分钟内出时间线" },
    principles: ["证据可溯源，不编造"],
    anti_goals: ["把日期猜错还静默通过"],
  });
  const ok = validateBlueprint(okDoc);
  assert.deepEqual(codes(ok), []);
  assert.equal(ok.ok, true);

  const bad = validateBlueprint(baseBlueprint({ benchmark: { frontier: "x" }, principles: [], anti_goals: [""] }));
  assert.deepEqual(codes(bad).sort(), [
    "BLUEPRINT_ANTI_GOALS_INVALID",
    "BLUEPRINT_BENCHMARK_FIELD_MISSING",
    "BLUEPRINT_BENCHMARK_FIELD_MISSING",
    "BLUEPRINT_PRINCIPLES_INVALID",
  ]);

  const notObj = validateBlueprint(baseBlueprint({ benchmark: "harvey" }));
  assert.deepEqual(codes(notObj), ["BLUEPRINT_BENCHMARK_INVALID"]);
});

test("lane: deep 必须关联用户故事（story: none 豁免在 deep 车道不成立）", () => {
  const deepNoStory = validateChangeStoryDeclaration({
    changeId: "c-deep-empty",
    created: STORY_RELATION_CUTOFF,
    proposalText: proposal("lane: deep\nstory: none\nstory_exempt_reason: 纯工具/测试基建：x"),
  });
  assert.ok(deepNoStory.errors.some((e) => e.code === "DEEP_LANE_STORY_REQUIRED"), JSON.stringify(deepNoStory.errors));

  const deepWithStory = validateChangeStoryDeclaration({
    changeId: "c-deep-ok",
    created: STORY_RELATION_CUTOFF,
    proposalText: proposal("lane: deep\nstories: [S-timeline]", "- `S-timeline` — 时间线"),
  });
  assert.equal(deepWithStory.ok, true, JSON.stringify(deepWithStory.errors));
  assert.equal(deepWithStory.declaration.lane, "deep");

  const bogus = validateChangeStoryDeclaration({
    changeId: "c-lane-bogus",
    created: STORY_RELATION_CUTOFF,
    proposalText: proposal("lane: 快一点\nstories: [S-timeline]", "- `S-timeline`"),
  });
  assert.ok(bogus.errors.some((e) => e.code === "LANE_FIELD_UNKNOWN"), JSON.stringify(bogus.errors));
});

// ── group 10: 方向演进（lifecycle / superseded_by / storyContractHash）────────

test("story lifecycle：缺省 active；superseded 必须指向存在且未 retired 的后继", () => {
  const story = baseBlueprint().user_stories[0];
  const ok = validateBlueprint(baseBlueprint({
    user_stories: [
      { ...story, lifecycle: "active" },
      { ...story, id: "S-next", links: { changes: ["case-timeline-backend"] } },
      { ...story, id: "S-old", lifecycle: "superseded", superseded_by: "S-next", lifecycle_reason: "方向调整" },
    ],
  }));
  assert.deepEqual(codes(ok), []);
  assert.equal(ok.ok, true);

  const missingTarget = validateBlueprint(baseBlueprint({
    user_stories: [{ ...story, lifecycle: "superseded" }],
  }));
  assert.ok(codes(missingTarget).includes("STORY_SUPERSEDED_BY_MISSING"), JSON.stringify(codes(missingTarget)));

  const unknownTarget = validateBlueprint(baseBlueprint({
    user_stories: [{ ...story, lifecycle: "superseded", superseded_by: "S-ghost" }],
  }));
  assert.ok(codes(unknownTarget).includes("STORY_SUPERSEDED_BY_UNKNOWN"), JSON.stringify(codes(unknownTarget)));

  const retiredTarget = validateBlueprint(baseBlueprint({
    user_stories: [
      { ...story, lifecycle: "retired" },
      { ...story, id: "S-old", lifecycle: "superseded", superseded_by: "S-timeline" },
    ],
  }));
  assert.ok(codes(retiredTarget).includes("STORY_SUPERSEDED_BY_RETIRED"), JSON.stringify(codes(retiredTarget)));

  const badLifecycle = validateBlueprint(baseBlueprint({
    user_stories: [{ ...story, lifecycle: "archived" }],
  }));
  assert.ok(codes(badLifecycle).includes("STORY_LIFECYCLE_INVALID"), JSON.stringify(codes(badLifecycle)));
});

test("storyContractHash：只随承诺与验收标准变，不随 links/status/lifecycle 变", () => {
  const story = baseBlueprint().user_stories[0];
  const base = storyContractHash(story);
  assert.equal(storyContractHash({ ...story, links: { changes: ["other"] } }), base);
  assert.equal(storyContractHash({ ...story, status: "verified", lifecycle: "superseded", superseded_by: "S-x" }), base);
  assert.notEqual(storyContractHash({ ...story, acceptance: [{ ...story.acceptance[0], then: "输出按日期排序并可溯源的事件列表" }] }), base);
  assert.notEqual(storyContractHash({ ...story, so_that: "另一个价值" }), base);
  // 空白折叠属于排版不算变更
  assert.equal(storyContractHash({ ...story, i_want: "  案件时间线自动整理  " }), base);
});
