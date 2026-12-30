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

const { abilityFormGroups, abilityFormCounts, abilityFormTotal, abilityInterfaceOf } = await import("../../../../packages/core/src/shared/lib/ability-forms.ts");
const { abilityHasOwnExplanation, localizeAbilityDescription, localizeAbilityLabel } = await import("../../../../packages/core/src/shared/lib/localizedContent.ts");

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
  assert.deepEqual(abilityInterfaceOf(null), { surfaces: [], widgets: [], actions: [] });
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
