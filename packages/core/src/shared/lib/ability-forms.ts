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
  /** 界面出口标题的多语言 overlay（本目录里 title 是中文底盘；按 BCP-47 键）。 */
  title_i18n?: Record<string, string> | null;
  type?: string | null;
  op?: string | null;
  gate?: string | null;
}

export interface AbilityFormInput {
  skills?: string[] | null;
  toolkits?: string[] | null;
  surfaces?: string[] | null;
  widgets?: Array<AbilityWidgetLike | string> | null;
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
 * 界面出口（widget）的显示名：中文底盘用 title；其他语言先查 `title_i18n`
 * （BCP-47 键，大小写不敏感，再退主语言段），没有 overlay 时退 en、再退底盘。
 * title 只有中文时，非中文界面不会只看到一句中文——老数据没 overlay 才回落。
 */
export function localizeWidgetTitle(widget: AbilityWidgetLike | null | undefined, locale?: string | null): string {
  if (!widget || typeof widget !== "object") return "";
  const base = String(widget.title ?? "").trim();
  const tag = String(locale ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (!tag || tag === "zh" || tag.startsWith("zh-")) return base;
  const map = widget.title_i18n && typeof widget.title_i18n === "object" ? widget.title_i18n : null;
  if (map) {
    const lookup = (want: string): string => {
      if (!want) return "";
      const direct = map[want];
      if (typeof direct === "string" && direct.trim()) return direct.trim();
      for (const [key, value] of Object.entries(map)) {
        if (key.toLowerCase() === want && typeof value === "string" && value.trim()) return value.trim();
      }
      return "";
    };
    const primary = tag.split("-")[0] ?? "";
    const picked = lookup(tag) || lookup(primary) || lookup("en");
    if (picked) return picked;
  }
  return base;
}

/**
 * 一条 ability 目前的实现形式，按 技能 → 工具包 → 界面出口 → 动作 的固定顺序。
 * 界面出口：有 widget 就列 widget（title，缺省 op，再缺省 type）；只声明了
 * surfaces 没有 widget 时，把 surface 名当作出口列出。两者都没有则不出现。
 *
 * `locale` 只影响界面出口的显示名（技能/工具包是标识符，不翻译）；同一条
 * widget 的去重按身份（op / 底盘 title / type）做，所以各语言下条数一致。
 */
export function abilityFormGroups(ability: AbilityFormInput | null | undefined, locale?: string | null): AbilityFormGroup[] {
  if (!ability) return [];
  const groups: AbilityFormGroup[] = [];
  const skills = cleanStrings(ability.skills);
  if (skills.length) groups.push({ kind: "skill", items: skills });
  const toolkits = cleanStrings(ability.toolkits);
  if (toolkits.length) groups.push({ kind: "toolkit", items: toolkits });

  const widgetItems: string[] = [];
  const seenWidgets = new Set<string>();
  for (const w of ability.widgets ?? []) {
    if (!w) continue;
    if (typeof w !== "object") {
      const raw = String(w).trim();
      if (raw && !seenWidgets.has(raw)) {
        seenWidgets.add(raw);
        widgetItems.push(raw);
      }
      continue;
    }
    const key = String(w.op ?? w.title ?? w.type ?? "").trim();
    if (key && seenWidgets.has(key)) continue;
    const label = localizeWidgetTitle(w, locale) || String(w.op ?? w.type ?? "").trim();
    if (!label) continue;
    if (key) seenWidgets.add(key);
    widgetItems.push(label);
  }
  const surfaceItems = cleanStrings(ability.surfaces);
  const interfaceItems = widgetItems.length ? widgetItems : surfaceItems;
  if (interfaceItems.length) groups.push({ kind: "interface", items: interfaceItems });

  const actions = cleanStrings(ability.actions);
  if (actions.length) groups.push({ kind: "action", items: actions });
  return groups;
}

/** 只要种类与条数的轻量摘要（卡片折叠行用），顺序同 abilityFormGroups。 */
export function abilityFormCounts(ability: AbilityFormInput | null | undefined, locale?: string | null): AbilityFormCount[] {
  return abilityFormGroups(ability, locale).map((group) => ({ kind: group.kind, count: group.items.length }));
}

/** 形式总数（条目数之和），没有形式时返回 0。 */
export function abilityFormTotal(ability: AbilityFormInput | null | undefined): number {
  return abilityFormGroups(ability).reduce((n, group) => n + group.items.length, 0);
}

/**
 * 一个功能集（pack）提供的 ability：按目录里的 packId 归属反查，保持目录原序。
 * 这是 pack 侧「按 ability 视角」呈现的唯一取数口径（与能力目录同源）。
 */
export function abilitiesForPack<T extends { packId?: string | null }>(
  abilities: T[] | null | undefined,
  packId: string | null | undefined,
): T[] {
  const want = String(packId ?? "").trim();
  if (!want) return [];
  return (abilities ?? []).filter((a) => String(a?.packId ?? "").trim() === want);
}

/**
 * 一条 ability 在目录里声明的界面出口（widgets + surfaces + ops + actions）。
 * 与 forms 分开：forms 是「谁在做」，这里是「它在哪个界面露面、能触发什么」。
 */
export function abilityInterfaceOf(ability: AbilityFormInput | null | undefined): {
  surfaces: string[];
  widgets: AbilityWidgetLike[];
  actions: string[];
  /** 只登记了 op 字符串、没有结构化声明的出口（数据里存在，别静默丢）。 */
  rawWidgets: string[];
} {
  if (!ability) return { surfaces: [], widgets: [], actions: [], rawWidgets: [] };
  const widgets: AbilityWidgetLike[] = [];
  const rawWidgets: string[] = [];
  for (const w of ability.widgets ?? []) {
    if (!w) continue;
    if (typeof w === "object") widgets.push(w);
    else {
      const text = String(w).trim();
      if (text) rawWidgets.push(text);
    }
  }
  return {
    surfaces: cleanStrings(ability.surfaces),
    widgets,
    actions: cleanStrings(ability.actions),
    rawWidgets,
  };
}
