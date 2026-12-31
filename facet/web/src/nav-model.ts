// nav-model.ts — 千面壳的唯一一份信息架构（IA）声明。
//
// 产品从"功能入口列表"变成"工作面"：看板、能力、工作台、功能集不再是并列的六个
// 页面，而是同一套对象在不同视角下的呈现。壳层因此不再用一张扁平的 tab 数组
// （旧做法：对话 / 基础层 / 创作台 / 看板 / 舰队 / 权限）——那是实现顺序，不是
// 用户的心智模型。
//
// 这里的模型是纯数据：谁进主行、谁进控制台、谁在组里有子项、当前视图点亮谁。
// App.tsx 只负责渲染，不再自己拼数组（否则下一次改 IA 又要在 1400 行组件里找）。

/** 主行/控制台里可以点到的视图。必须是 App 的 `View` 的子集。 */
export type NavTarget =
  | "home"
  | "chat"
  | "abilities"
  | "abilitiesBoard"
  | "dashboards"
  | "catalog"
  | "packs"
  | "domains"
  | "objects"
  | "studio"
  | "fleets"
  | "tide"
  | "infra"
  | "expose"
  | "rbac"
  | "comm"
  | "mine"
  | "curate"
  | "settings";

export interface NavEntry {
  /** 视图 id；点击时直接 `go(id)`。 */
  id: NavTarget;
  /** i18n key（文案不在这里写死，五语同键）。 */
  labelKey: string;
  /** 深链地址；与本条 id 的 hash 一致，子项也各自可达。 */
  hash: string;
  /** 稳定 testid，e2e 与真机巡检都靠它，不靠本地化文案。 */
  testId: string;
  /** 组内子项：父项自己也可点（点父项进入默认子项）。 */
  children?: NavEntry[];
  /** 仅管理员可见（内容运营）。 */
  adminOnly?: boolean;
}

export const HOME_HASH = "#/home";
/** 介绍页的独立地址（登录后 `#/` 固定落到工作台首页，介绍页只有这条路）。 */
export const INTRO_HASH = "#/intro";

function entry(id: NavTarget, labelKey: string, hash: string, extra: Partial<NavEntry> = {}): NavEntry {
  return { id, labelKey, hash, testId: `facet-nav-${id}`, ...extra };
}

/** 主行：一天里反复用的工作面。登录前只有公开面。 */
export function primaryNav(signedIn: boolean): NavEntry[] {
  const abilities = entry("abilities", "facetNav.abilities", "#/abilities", {
    children: [
      entry("abilities", "facetNav.abilitiesCatalog", "#/abilities"),
      entry("abilitiesBoard", "facetNav.abilitiesBoard", "#/abilities/board"),
    ],
  });
  // 资源 = 素材目录（六物种）+ 市场 + 领域方案 + 方案对象。它们原来散在主导航、
  // 账号菜单和页脚三处，现在一个入口、四个去处，深链一条不变。
  const resources = entry("catalog", "facetNav.resources", "#/catalog", {
    children: [
      entry("catalog", "facetShell.entries.catalog", "#/catalog"),
      entry("packs", "facetShell.entries.packs", "#/packs"),
      entry("domains", "facetShell.entries.domains", "#/domains"),
      entry("objects", "facetShell.entries.objects", "#/objects"),
    ],
  });
  const chat = entry("chat", "nav.chat", "#/chat");
  if (!signedIn) return [chat, abilities, resources];
  return [
    entry("home", "facetShell.entries.home", HOME_HASH),
    chat,
    abilities,
    entry("dashboards", "facetNav.dashboards", "#/dashboards"),
    resources,
  ];
}

/** 控制台：装、跑、审、看的地方。按月用几次，不占主行宽度。 */
export function consoleNav(signedIn: boolean): NavEntry[] {
  if (!signedIn) return [];
  return [
    entry("studio", "facetShell.entries.studio", "#/studio"),
    entry("fleets", "facetShell.entries.fleets", "#/fleets"),
    entry("tide", "facetShell.entries.tide", "#/tide"),
    entry("infra", "facetShell.entries.infra", "#/infra"),
    entry("expose", "facetShell.entries.expose", "#/expose"),
    entry("rbac", "facetShell.entries.rbac", "#/rbac"),
    entry("comm", "facetShell.entries.comm", "#/comm"),
    entry("mine", "facetShell.entries.mine", "#/mine"),
    entry("settings", "facetShell.account.settings", "#/settings"),
  ];
}

/** 视图 → 主行点亮项。详情页、子页与画布页都归到它所属的那一组。 */
const ACTIVE_BY_VIEW: Record<string, NavTarget> = {
  home: "home",
  chat: "chat",
  abilities: "abilities",
  abilitiesBoard: "abilities",
  abilityDetail: "abilities",
  dashboards: "dashboards",
  // 单块看板、spec 画布、旧工作台都是「看板」这一组的不同呈现。
  dashboardBoard: "dashboards",
  workbench: "dashboards",
  workbenchSpec: "dashboards",
  catalog: "catalog",
  packs: "catalog",
  packDetail: "catalog",
  domains: "catalog",
  domainDetail: "catalog",
  objects: "catalog",
  objectDetail: "catalog",
  studio: "studio",
  expose: "expose",
  fleets: "fleets",
  tide: "tide",
  infra: "infra",
  rbac: "rbac",
  comm: "comm",
  mine: "mine",
  curate: "curate",
  settings: "settings",
};

/** 当前视图该点亮哪一项；介绍页/法务页不属于任何一组（返回 null）。 */
export function activeNavId(view: string): NavTarget | null {
  return ACTIVE_BY_VIEW[view] ?? null;
}

/** 一个视图是否属于某个导航条的「子树」（父项带子项时用于 aria-current）。 */
export function navEntryContains(item: NavEntry, view: string): boolean {
  if (item.id === view) return true;
  return (item.children ?? []).some((child) => child.id === view);
}
