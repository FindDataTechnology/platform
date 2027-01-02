// ── Facet dashboard catalog ─────────────────────────────────────────────────
//
// One discovery model for every dashboard the host can show:
//   - built-in Facet boards (declared here, owned by the host),
//   - platform layer dashboards (declared by the shared capability registry),
//   - pack-provided boards (declared by an installed pack's legacy
//     `manifest.dashboard` or its `manifest.dashboards[]`, served by
//     `/api/pack-dashboard/<packId>/<dashboardId>/`).
//
// This file is a PROJECTION of `capability-registry.js`: it does not compute a
// second count or merge its own list. Product views read this catalog, so
// installing a pack with a dashboard makes it appear, uninstalling removes it,
// and adding a provider declaration only touches the registry.

import {
  buildCapabilityRegistry,
  normalizeInstalledPacks,
} from "./capability-registry.js";

export const BUILTIN_DASHBOARDS = Object.freeze([
  Object.freeze({
    id: "observability",
    title: "Facet 观测看板",
    description: "数字工位墙、蓝图进度、BDD 覆盖、Harness 层、运行时健康、Tide 收尾与评测、统一观测、能力闭环、Goal Loop、工作叙事与长期协作指标",
    // 原手写页 observability.html 已物理删除（统一到 workbench-spec/1 的最后一个
    // 例外）：没有独立页面可外链，整张看板就是 platformBoardSpec 生成的 spec。
    kind: "static",
  }),
  Object.freeze({
    id: "fleet",
    title: "机队运维看板",
    description: "机器在线与静默、心跳 age、最近事件、需要处理的判定项、退役在册；数据只走 tide-ops-capability 读 op，随本机 FACET 渲染，不开公网面",
    // 与 observability 同款：没有独立页面，整张看板就是 platformBoardSpec 生成的
    // spec。本机 127.0.0.1 上渲染，谁登录本机看板谁看得到，不对外暴露机器清单。
    kind: "static",
  }),
  Object.freeze({
    id: "connector",
    title: "连接器中枢",
    description: "FACET Connector Ability 自有看板：连接链路、账号、Pack 绑定台账、运行脉冲与 Provider 目录",
    href: "/connector",
    kind: "static",
    openMode: "new-tab",
  }),
  Object.freeze({
    id: "artifacts",
    title: "产出物看板",
    description: "人可读成果：架构图、规范、报告、证据包与交互页面；版本化评审、发布门禁与来源证据",
    href: "/artifacts",
    kind: "static",
    openMode: "new-tab",
  }),
  Object.freeze({
    id: "tide-sprint",
    title: "Tide 快速冲刺看板",
    description: "全量任务看板：分组状态、18 槽泵运行态、任务流水线说明与给智能体的只读 API（/api/tide/sprint）",
    href: "/sprint",
    kind: "static",
    openMode: "new-tab",
  }),
  Object.freeze({
    id: "tide-human-board",
    title: "Tide 人工看板",
    description: "我现在该关心什么、多智能体、波次全景、产品故事全景、系统活动与编制配置",
    href: "#/tide",
    kind: "native",
    openMode: "same-tab",
  }),
]);

/** Built-in entries carry a stable `builtin:<id>` key and no pack fields. */
export function builtinDashboardEntries(builtins = BUILTIN_DASHBOARDS) {
  return buildCapabilityRegistry({
    builtins,
    packs: [],
    platformDeclarations: [],
  }).capabilities.dashboards;
}

/**
 * Pack dashboard entries, projected from the installed packs through the
 * capability registry. A pack yields one entry per declared board: legacy
 * `manifest.dashboard` keeps its original `pack:<packId>` key and bare href;
 * `manifest.dashboards[]` entries get one catalog row each with their stable
 * `dashboardId` and a `/api/pack-dashboard/<packId>/<dashboardId>/` href.
 */
export function packDashboardEntries(installedPacks = []) {
  const registry = buildCapabilityRegistry({
    packs: normalizeInstalledPacks(installedPacks),
    builtins: [],
    platformDeclarations: [],
  });
  return registry.capabilities.dashboards.filter((d) => d.source === "pack");
}

export function buildDashboardCatalogPayload({
  builtins = BUILTIN_DASHBOARDS,
  packs = [],
  now = Date.now(),
  store = null,
  error = null,
  platformDeclarations = undefined,
  workspaceUrl = undefined,
  workbenchUrls = undefined,
} = {}) {
  const registry = buildCapabilityRegistry({
    packs: normalizeInstalledPacks(packs),
    builtins,
    ...(platformDeclarations !== undefined ? { platformDeclarations } : {}),
    ...(workspaceUrl !== undefined ? { workspaceUrl } : {}),
    ...(workbenchUrls !== undefined ? { workbenchUrls } : {}),
  });
  return {
    ok: true,
    dashboards: registry.capabilities.dashboards,
    sources: ["builtin_dashboards", "platform_layers", "installed_packs"],
    sampledAt: now,
    ...(store ? { store } : {}),
    ...(error ? { error } : {}),
  };
}