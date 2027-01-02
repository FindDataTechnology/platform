// nav-model.ts — 千面壳的唯一一份信息架构（IA）声明。
//
// 面向人的使用面只有四扇门：工作台 / 对话 / 能力 / 方案。构建与治理面（Tide 构建、
// 运行观测、对外入口、权限与决策、交流中心）折叠在「控制台」菜单里；个人内容
// （我的方案 / 我的发布 / 设置）留在账号菜单。实现顺序、旧入口与执行层设置不进入主行。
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
  | "credentials"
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

/** 主行：一天里反复用的四扇门。登录前只有公开面（对话 / 能力 / 方案）。 */
export function primaryNav(signedIn: boolean): NavEntry[] {
  // 能力 = Ability 目录 + 能力域（domainBindings 视图）+ 建设看板（仅建设者看）。
  // 领域方案不再另立 73 条声明口径：能力域与能力目录同源，建设看板只标规划缺口。
  const abilities = entry("abilities", "facetNav.abilities", "#/abilities", {
    children: [
      entry("abilities", "facetNav.abilitiesCatalog", "#/abilities"),
      entry("domains", "facetShell.entries.domains", "#/domains"),
      entry("abilitiesBoard", "facetNav.abilitiesBoard", "#/abilities/board"),
    ],
  });
  // 方案 = 由 Ability 组装的 Pack / 应用市场 + 看板工作台。旧的素材目录（六物种）/
  // 智能体市场（按 agent 数筛）/ 方案对象不再作为主入口，旧 hash 走兼容跳转。
  const solutions = entry("packs", "facetNav.solutions", "#/packs", {
    children: [
      entry("packs", "facetShell.entries.packs", "#/packs"),
      entry("dashboards", "facetNav.dashboards", "#/dashboards"),
    ],
  });
  const chat = entry("chat", "nav.chat", "#/chat");
  if (!signedIn) return [chat, abilities, solutions];
  return [
    entry("home", "facetShell.entries.home", HOME_HASH),
    chat,
    abilities,
    solutions,
  ];
}

/** 控制台：构建、运行、治理、协作。按月用几次，不占主行宽度；个人入口在账号菜单。 */
export function consoleNav(signedIn: boolean): NavEntry[] {
  if (!signedIn) return [];
  return [
    entry("tide", "facetShell.entries.tide", "#/tide"),
    entry("infra", "facetShell.entries.infra", "#/infra"),
    entry("expose", "facetShell.entries.expose", "#/expose"),
    entry("rbac", "facetShell.entries.rbac", "#/rbac"),
    // 凭据（credential ability）：清单是元数据面，明文要本机 owner 确认+用途。
    entry("credentials", "facetShell.entries.credentials", "#/credentials"),
    entry("comm", "facetShell.entries.comm", "#/comm"),
  ];
}

/** 视图 → 主行点亮项。详情页、子页与画布页都归到它所属的那一组。 */
const ACTIVE_BY_VIEW: Record<string, NavTarget> = {
  home: "home",
  chat: "chat",
  abilities: "abilities",
  abilitiesBoard: "abilities",
  abilityDetail: "abilities",
  // 能力域是能力目录的一个视图（domainBindings），不再属于旧的「资源」。
  domains: "abilities",
  domainDetail: "abilities",
  // 方案 = Pack 市场 / 我的方案 / 看板工作台 / 方案详情。
  packs: "packs",
  packDetail: "packs",
  dashboards: "packs",
  dashboardBoard: "packs",
  workbench: "packs",
  workbenchSpec: "packs",
  // 旧路由（App 会跳到新地址，保留兜底映射避免导航丢高亮）。
  catalog: "abilities",
  objects: "packs",
  objectDetail: "packs",
  // 构建与治理面。
  tide: "tide",
  infra: "infra",
  expose: "expose",
  rbac: "rbac",
  // 凭据与权限同属治理面；它是独立一页（明文读取有独立的审批门）。
  credentials: "credentials",
  comm: "comm",
  // 账号菜单里的个人页（我的方案 / 我的发布 / 设置）不点亮主行/控制台。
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
