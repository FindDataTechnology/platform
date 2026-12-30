// 能力实现形式（forms）与多语言解释覆盖的纯逻辑单测。
// 两件事被锁住：
//   1. 形式的投影口径——顺序固定（技能 → 工具包 → 界面出口 → 动作）、去重去空、
//      没有数据的形式不出现（不补空壳）、widget 的标题缺省链（title → op → type）；
//   2. 「这项能力在某个语言里有没有自己的解释」——overlay 命中 / 中文底盘 /
//      都不命中（回退）三态，详情页的语言覆盖与回退提示都依赖它。
//
// Run: node --test facet/web/src/lib/ability-forms.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const { abilityFormGroups, abilityFormCounts, abilityFormTotal, abilityInterfaceOf, localizeWidgetTitle, abilitiesForPack } = await import("../../../../packages/core/src/shared/lib/ability-forms.ts");
const { abilityHasOwnExplanation, localizeAbilityDescription, localizeAbilityLabel, localizeAbilityExplain } = await import("../../../../packages/core/src/shared/lib/localizedContent.ts");

test("forms: 固定顺序 skill → toolkit → interface → action，且不含没有数据的形式", () => {
  const groups = abilityFormGroups({
    skills: ["b", "a", "a", " "],
    toolkits: ["tk"],
    widgets: [{ title: "法条效力" }, { op: "legal.op" }, { type: "table" }, {}],
    actions: ["open"],
  });
  assert.deepEqual(groups.map((g) => g.kind), ["skill", "toolkit", "interface", "action"]);
  assert.deepEqual(groups[0].items, ["b", "a"]);
  assert.deepEqual(groups[2].items, ["法条效力", "legal.op", "table"]);
  assert.deepEqual(abilityFormCounts({ skills: ["s"], toolkits: [], actions: ["a"] }), [
    { kind: "skill", count: 1 },
    { kind: "action", count: 1 },
  ]);
  assert.equal(abilityFormTotal({ skills: ["s", "t"], toolkits: ["k"] }), 3);
});

test("forms: 没有 widget 时界面出口退回 surfaces；两者都没有则没有 interface 组", () => {
  assert.deepEqual(abilityFormGroups({ surfaces: ["dashboard"] }).map((g) => g.kind), ["interface"]);
  assert.deepEqual(abilityFormGroups({ surfaces: ["dashboard"] })[0].items, ["dashboard"]);
  assert.deepEqual(abilityFormGroups({ skills: ["s"] }).map((g) => g.kind), ["skill"]);
  assert.deepEqual(abilityFormGroups(null), []);
  assert.equal(abilityFormTotal(undefined), 0);
});

test("interface: surfaces / widgets / actions 分开投影，坏 widget 不会漏进来", () => {
  const iface = abilityInterfaceOf({ surfaces: ["workbench"], widgets: [{ title: "t" }, null, "x"], actions: ["a"] });
  assert.deepEqual(iface.surfaces, ["workbench"]);
  assert.equal(iface.widgets.length, 1);
  assert.deepEqual(iface.actions, ["a"]);
  // 字符串形态的 op 不丢：单列 rawWidgets（数据里确有 5 条这种登记）
  assert.deepEqual(iface.rawWidgets, ["x"]);
  assert.deepEqual(abilityInterfaceOf(null), { surfaces: [], widgets: [], actions: [], rawWidgets: [] });
});

const ability = {
  label: "法律检索",
  description: "按文书口径检索法条。",
  i18n: {
    en: { label: "Legal research", description: "Retrieve statutes by document." },
    ja: { label: "法務調査", description: "文書に基づき法令を検索します。" },
  },
};

test("explain: 中文底盘 + overlay 都算「有自有解释」，缺的语言如实返回 false", () => {
  assert.equal(abilityHasOwnExplanation(ability, "zh-CN"), true);
  assert.equal(abilityHasOwnExplanation(ability, "zh"), true);
  assert.equal(abilityHasOwnExplanation(ability, "en"), true);
  assert.equal(abilityHasOwnExplanation(ability, "ja-JP"), true);
  assert.equal(abilityHasOwnExplanation(ability, "es"), false);
  assert.equal(abilityHasOwnExplanation(ability, "fr"), false);
  assert.equal(abilityHasOwnExplanation(null, "en"), false);
});

test("explain: 没有自有解释时仍回退出文本（en 优先，再回退中文底盘）", () => {
  assert.equal(localizeAbilityLabel(ability, "es"), "Legal research");
  assert.equal(localizeAbilityDescription(ability, "es"), "Retrieve statutes by document.");
  assert.equal(localizeAbilityLabel(ability, "zh-CN"), "法律检索");
  // 没有 en overlay 时，非中文语言回退到中文底盘：这时需要读面提示「回退」
  const zhOnly = { label: "仅中文", description: "只有中文解释。" };
  assert.equal(abilityHasOwnExplanation(zhOnly, "es"), false);
  assert.equal(localizeAbilityDescription(zhOnly, "es"), "只有中文解释。");
});

test("widget 标题：有 title_i18n 按语言取，缺省退 en 再退中文底盘；zh 直接底盘", () => {
  const w = { op: "w.demo", title: "法条效力", title_i18n: { en: "Statute validity", "ja-JP": "法令の効力" } };
  assert.equal(localizeWidgetTitle(w, "zh-CN"), "法条效力");
  assert.equal(localizeWidgetTitle(w, "en"), "Statute validity");
  assert.equal(localizeWidgetTitle(w, "ja-jp"), "法令の効力");
  // 没写 fr → 退 en overlay；en 也没有 → 退底盘
  assert.equal(localizeWidgetTitle(w, "fr"), "Statute validity");
  assert.equal(localizeWidgetTitle({ op: "w.raw", title: "旧标题" }, "en"), "旧标题");
  assert.equal(localizeWidgetTitle({ op: "w.op" }, "en"), "");
});

test("forms: 带多语言标题时，各语言的界面出口条数与身份一致（去重按 op/title 身份键）", () => {
  const a = {
    widgets: [
      { op: "w.a", title: "甲", title_i18n: { en: "A" } },
      { op: "w.a", title: "甲(重复)", title_i18n: { en: "A dup" } },
      { op: "w.b", title: "乙", title_i18n: { en: "B" } },
      "w.raw",
    ],
  };
  assert.deepEqual(abilityFormGroups(a, "zh-CN")[0].items, ["甲", "乙", "w.raw"]);
  assert.deepEqual(abilityFormGroups(a, "en")[0].items, ["A", "B", "w.raw"]);
  assert.deepEqual(abilityFormCounts(a, "en"), abilityFormCounts(a, "zh-CN"));
});

test("abilitiesForPack: 按 packId 归属反查，保持目录序，空/缺省返回空", () => {
  const list = [
    { id: "a1", packId: "p1" },
    { id: "a2", packId: "p2" },
    { id: "a3", packId: "p1" },
    { id: "a4" },
  ];
  assert.deepEqual(abilitiesForPack(list, "p1").map((x) => x.id), ["a1", "a3"]);
  assert.deepEqual(abilitiesForPack(list, " "), []);
  assert.deepEqual(abilitiesForPack(null, "p1"), []);
});

test("解释块: 有 overlay 用 overlay（own），英文缺省回退 en 并标 source=en，再没有回退底盘", () => {
  const ab = {
    explain: {
      whenToUse: "中文何时用", delivers: ["中文交付"], boundaries: ["中文边界"],
      i18n: {
        en: { whenToUse: "EN when", delivers: ["EN delivers"], boundaries: ["EN boundary"] },
        ja: { whenToUse: "JA when", delivers: [], boundaries: [] },
      },
    },
  };
  const zh = localizeAbilityExplain(ab, "zh-CN");
  assert.equal(zh.own, true);
  assert.equal(zh.source, "zh-CN");
  assert.equal(zh.whenToUse, "中文何时用");
  const en = localizeAbilityExplain(ab, "en");
  assert.equal(en.own, true);
  assert.equal(en.whenToUse, "EN when");
  // ja 的 overlay 存在但只有 whenToUse：仍算自有解释（该语言作者写了）
  const ja = localizeAbilityExplain(ab, "ja");
  assert.equal(ja.own, true);
  assert.equal(ja.whenToUse, "JA when");
  // fr 没有 overlay → 回退 en，标注 own=false/source=en，读面据此提示「回退」
  const fr = localizeAbilityExplain(ab, "fr");
  assert.equal(fr.own, false);
  assert.equal(fr.source, "en");
  assert.equal(fr.whenToUse, "EN when");
  const zhOnly = { explain: { whenToUse: "只有中文" } };
  const es = localizeAbilityExplain(zhOnly, "es");
  assert.equal(es.own, false);
  assert.equal(es.source, "zh-CN");
  assert.equal(localizeAbilityExplain({}, "en"), null);
  assert.equal(localizeAbilityExplain(null, "en"), null);
});
