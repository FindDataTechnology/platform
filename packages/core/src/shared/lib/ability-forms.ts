// ── Ability forms（实现形式）─────────────────────────────────────────────────
//
// Ability 是「承诺层」：一项能被许诺、组合、评测的能力（做什么、由谁提供、
// 属于哪个领域）。实现形式（form）是「现在靠什么把它做出来」：一个技能包、
// 一个工具包、一个界面出口、一个动作。两者不是同一层：
//
//   · 形式可以换（skill → toolkit → HTTP 工具），ability 的定义不变；
//   · 一个 ability 可以同时被多种形式承载，也可以一种都没有（只登记了意向）；
//   · 所以读面上「能力」永远是主语，形式只是它的定语，且默认折叠。
//
// 这里只做纯投影：把一条 ability 目录条目里散落的 skills / toolkits /
// surfaces / widgets / actions 收成按种类分组的 forms[]，供目录、详情页与
// 看板共用。没有数据的形式种类不出现——不补空壳，也不猜 MCP（v1 目录条目
// 里没有 MCP 声明，MCP 是 pack 侧的载体，不在 ability 条目上）。

export type AbilityFormKind = "skill" | "toolkit" | "interface" | "action";

/** i18n 键后缀：`domainsPage.abilityCatalog.forms.<kind>`。 */
export const ABILITY_FORM_KINDS: AbilityFormKind[] = ["skill", "toolkit", "interface", "action"];

export interface AbilityWidgetLike {
  title?: string | null;
  type?: string | null;
  op?: string | null;
  gate?: string | null;
}

export interface AbilityFormInput {
  skills?: string[] | null;
  toolkits?: string[] | null;
  surfaces?: string[] | null;
  widgets?: AbilityWidgetLike[] | null;
  actions?: string[] | null;
}

export interface AbilityFormGroup {
  kind: AbilityFormKind;
  /** 该形式下的条目：技能名 / 工具包名 / 界面出口名（widget 标题，缺省用 op）/ 动作名。 */
  items: string[];
}

export interface AbilityFormCount {
  kind: AbilityFormKind;
  count: number;
}

function cleanStrings(values: Array<string | null | undefined> | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values ?? []) {
    const text = String(raw ?? "").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

/**
 * 一条 ability 目前的实现形式，按 技能 → 工具包 → 界面出口 → 动作 的固定顺序。
 * 界面出口：有 widget 就列 widget（title，缺省 op，再缺省 type）；只声明了
 * surfaces 没有 widget 时，把 surface 名当作出口列出。两者都没有则不出现。
 */
export function abilityFormGroups(ability: AbilityFormInput | null | undefined): AbilityFormGroup[] {
  if (!ability) return [];
  const groups: AbilityFormGroup[] = [];
  const skills = cleanStrings(ability.skills);
  if (skills.length) groups.push({ kind: "skill", items: skills });
  const toolkits = cleanStrings(ability.toolkits);
  if (toolkits.length) groups.push({ kind: "toolkit", items: toolkits });

  const widgetItems = cleanStrings((ability.widgets ?? []).map((w) => w?.title ?? w?.op ?? w?.type));
  const surfaceItems = cleanStrings(ability.surfaces);
  const interfaceItems = widgetItems.length ? widgetItems : surfaceItems;
  if (interfaceItems.length) groups.push({ kind: "interface", items: interfaceItems });

  const actions = cleanStrings(ability.actions);
  if (actions.length) groups.push({ kind: "action", items: actions });
  return groups;
}

/** 只要种类与条数的轻量摘要（卡片折叠行用），顺序同 abilityFormGroups。 */
export function abilityFormCounts(ability: AbilityFormInput | null | undefined): AbilityFormCount[] {
  return abilityFormGroups(ability).map((group) => ({ kind: group.kind, count: group.items.length }));
}

/** 形式总数（条目数之和），没有形式时返回 0。 */
export function abilityFormTotal(ability: AbilityFormInput | null | undefined): number {
  return abilityFormGroups(ability).reduce((n, group) => n + group.items.length, 0);
}

/**
 * 一条 ability 在目录里声明的界面出口（widgets + surfaces + ops + actions）。
 * 与 forms 分开：forms 是「谁在做」，这里是「它在哪个界面露面、能触发什么」。
 */
export function abilityInterfaceOf(ability: AbilityFormInput | null | undefined): {
  surfaces: string[];
  widgets: AbilityWidgetLike[];
  actions: string[];
} {
  if (!ability) return { surfaces: [], widgets: [], actions: [] };
  return {
    surfaces: cleanStrings(ability.surfaces),
    widgets: (ability.widgets ?? []).filter((w) => w && typeof w === "object"),
    actions: cleanStrings(ability.actions),
  };
}
