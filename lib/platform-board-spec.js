// ── Platform board → workbench-spec/1（12 条 builtin/layer 看板的统一形态）─────
//
// Every hand-written builtin/layer board becomes ONE renderable spec with two layers:
//
//   1. data widgets — bound to a declared ability op (`ability` + `op`), rendered by
//      `<Workbench>` from the read envelope of `/api/ability-ops/<ability>/<op>`.
//      A failing op renders an error state with its reason; it never renders 0.
//   2. the original page — embedded through the `iframe` provider with its URL
//      declared in `spec.sources` (the validator rejects undeclared iframe urls),
//      so the full page stays reachable while its headline numbers move to widgets.
//
// A board whose page lives on another platform gets an honest `platform.external`
// widget: it reports that no local source exists instead of drawing an empty chart.

/** op → { title, type, columns? } for every widget a platform board carries. */
export const BOARD_WIDGETS = Object.freeze({
  "builtin:observability": [
    { op: "runtime.gate-receipts", type: "metric", title: "闸门回执" },
    { op: "runtime.ports", type: "table", title: "本地端口", columns: [["name", "组件"], ["port", "端口"], ["state", "状态"], ["serves", "作用"]] },
    { op: "runtime.harness", type: "table", title: "Harness 目录", columns: [["name", "Harness"], ["model", "模型"], ["priority", "优先级"]] },
  ],
  "builtin:connector": [
    { op: "connector.credential", type: "metric", title: "凭证状态" },
    { op: "connector.servers", type: "table", title: "连接器服务", columns: [["name", "服务"], ["command", "启动"], ["envRefs", "环境引用"]] },
  ],
  "builtin:artifacts": [
    { op: "artifacts.receipts", type: "metric", title: "回执结论" },
    { op: "artifacts.recent", type: "table", title: "最近交付", columns: [["id", "change"], ["verdict", "结论"], ["checks", "检查"], ["settledAt", "结算时间"]] },
  ],
  "builtin:tide-sprint": [
    { op: "tide.capacity", type: "metric", title: "并发容量" },
    { op: "tide.packets", type: "table", title: "任务分组", columns: [["group", "分组"], ["total", "任务"], ["states", "状态分布"]] },
    { op: "tide.waves", type: "table", title: "波次", columns: [["id", "波次"], ["status", "状态"], ["packets", "任务"], ["capacity", "容量"], ["updatedAt", "更新时间"]] },
  ],
  "builtin:tide-human-board": [
    { op: "tide.capacity", type: "metric", title: "并发容量" },
    { op: "tide.packets", type: "table", title: "任务分组", columns: [["group", "分组"], ["total", "任务"], ["states", "状态分布"]] },
  ],
  "layer:rbac:rbac-console": [
    { op: "rbac.mode", type: "metric", title: "当前档位" },
    { op: "rbac.policies", type: "table", title: "策略", columns: [["policy", "策略"], ["subject", "主体"], ["resource", "资源"], ["action", "动作"], ["effect", "效果"], ["mode", "档位"], ["createdAt", "创建时间"]] },
  ],
  "layer:mcp:mcp-catalog": [
    { op: "registry.mcp", type: "table", title: "MCP 服务", columns: [["name", "服务"], ["source", "来源"], ["command", "启动"], ["envRefs", "环境引用"]] },
  ],
  "layer:skills:skills-catalog": [
    { op: "registry.skills", type: "table", title: "技能", columns: [["pack", "功能集"], ["skill", "技能"], ["kind", "类型"]] },
  ],
  "layer:packs:my-packs": [
    { op: "registry.packs", type: "metric", title: "已装功能集" },
    { op: "registry.skills", type: "table", title: "技能名册", columns: [["pack", "功能集"], ["skill", "技能"], ["kind", "类型"]] },
  ],
  // 永忆（Memory）：主体在 fd_memory 库的 memory.pages（1,183 页 / 22,744 条
  // 页间链接），不是 facet 库里那十几条协作摘要——后者只作为并列口径进 hint。
  "layer:memory:memory-workbench": [
    { op: "memory.stats", type: "metric", title: "记忆页" },
    { op: "memory.entries", type: "table", title: "最近记忆页", columns: [["title", "标题"], ["type", "类型"], ["tier", "层"], ["project", "项目"], ["uses", "使用"], ["updatedAt", "更新时间"]] },
  ],
  // 知识（Knowledge）：主结构在 facet 库 main.knowledge_*（pages/feeds/digests）。
  // 表在、内容未导入时 op 报 empty 并说明原因，不再拿"平台页面承载"当永假错误。
  "layer:knowledge:knowledge-workbench": [
    { op: "knowledge.pages", type: "metric", title: "知识页" },
    { op: "knowledge.sources", type: "table", title: "知识来源", columns: [["label", "来源"], ["scope", "归属"], ["reads", "读取"], ["state", "状态"], ["lastUsedAt", "最近使用"]] },
    { op: "knowledge.recent", type: "table", title: "最近知识页", columns: [["title", "标题"], ["rel", "关联"], ["status", "状态"], ["trust", "信任"], ["verifiedAt", "验证时间"]] },
  ],
  // 词元（Ciyuan）：MCP 通道状态由本机自检给出（operator mcp.json + fd-mcp-gateway）。
  "layer:ciyuan:ciyuan-workbench": [
    { op: "ciyuan.summary", type: "metric", title: "词元通道" },
    { op: "ciyuan.channels", type: "table", title: "MCP 通道", columns: [["name", "通道"], ["state", "状态"], ["detail", "说明"]] },
  ],
});

/** Every platform board key carries an ability when it has data widgets. */
export const BOARD_ABILITY = Object.freeze({
  "builtin:observability": "facet-runtime-observability",
  "builtin:connector": "facet-connector-hub",
  "builtin:artifacts": "facet-artifact-ledger",
  "builtin:tide-sprint": "facet-tide-sprint",
  "builtin:tide-human-board": "facet-tide-sprint",
  "layer:rbac:rbac-console": "facet-rbac-console",
  "layer:mcp:mcp-catalog": "facet-registry-catalog",
  "layer:skills:skills-catalog": "facet-registry-catalog",
  "layer:packs:my-packs": "facet-registry-catalog",
  "layer:knowledge:knowledge-workbench": "facet-knowledge-base",
  "layer:memory:memory-workbench": "facet-memory-store",
  "layer:ciyuan:ciyuan-workbench": "facet-ciyuan-hub",
});

/**
 * Boards whose page (and therefore its data) lives on another platform entirely.
 *
 * Empty now, and that is the point: knowledge was the last one, and the local PG
 * already carries its master structure (main.knowledge_pages / feeds / digests /
 * attestations) — only the content import has not run yet. That is an `empty` with
 * a reason, not a "no local source" error. 永忆 and 词元 moved off this list earlier
 * (fd_memory.memory.*, MCP channel self-check).
 */
export const PLATFORM_PAGE_BOARDS = Object.freeze([]);

export function embedUrl(href) {
  const h = String(href ?? "").trim();
  if (!h) return "";
  if (h.startsWith("http://") || h.startsWith("https://")) return h;
  if (h.startsWith("#/")) return `/${h}`;
  return h.startsWith("/") ? h : `/${h}`;
}

function specIdFor(id) {
  const slug = String(id ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `board-${slug || "platform"}`;
}

function widgetId(op) {
  return `w-${op.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;
}

function dataWidget(boardKey, ability, entry) {
  const base = {
    id: widgetId(entry.op),
    type: entry.type,
    title: entry.title,
    ability,
    op: entry.op,
    span: { col: entry.type === "metric" ? 1 : 3 },
  };
  if (entry.type === "table") {
    return {
      ...base,
      rowKey: entry.columns?.[0]?.[0] ?? "id",
      columns: (entry.columns ?? []).map(([key, header]) => ({ key, header })),
    };
  }
  return base;
}

/**
 * Build the workbench-spec/1 for one platform board.
 * `/api/dashboards` and the hosts both read this — the board on screen is the spec.
 */
export function platformBoardSpec({ key, id, title, description, href, kind } = {}) {
  const url = embedUrl(href);
  const name = String(title ?? id ?? "看板");
  const desc = String(description ?? "");
  const boardKey = String(key ?? "");
  const widgets = BOARD_WIDGETS[boardKey] ?? null;
  const ability = BOARD_ABILITY[boardKey] ?? null;
  const isPlatformPage = PLATFORM_PAGE_BOARDS.includes(boardKey);

  const groups = [
    {
      id: "overview",
      title: "说明",
      widgets: [
        {
          id: "about",
          type: "text",
          title: "说明",
          static: true,
          span: { col: 3 },
          text: `${desc}${desc ? "\n\n" : ""}本看板按 workbench-spec/1 定义，整页由 spec 渲染：数字来自 ability op 读面（失败显示错误态与原因，不画 0，空表说清"表在、内容没导入"）。原手写页不再内嵌——它退为右上角的「打开完整页面」外链，只承担页面级交互，看板本身不依赖它的渲染。`,
        },
      ],
    },
  ];

  if (widgets && ability) {
    groups.push({ id: "data", title: "实时数据", widgets: widgets.map((entry) => dataWidget(boardKey, ability, entry)) });
  } else if (isPlatformPage) {
    groups.push({
      id: "data",
      title: "实时数据",
      widgets: [
        {
          id: widgetId("platform.external"),
          type: "table",
          title: "数据源",
          ability: "facet-platform-page",
          op: "platform.external",
          args: { page: url },
          span: { col: 3 },
          columns: [{ key: "name", header: "数据源" }],
        },
      ],
    });
  }

  // 原手写页刻意不再内嵌（openspec 2.5）：一张 iframe 会让"看板"变成旧页面的
  // 画框，数据 widget 反而成了装饰。页面 URL 仍写进 spec.sources（它是内容源），
  // 由宿主渲染成「打开完整页面」外链，页面级交互留在那边，看板只做数据。
  return {
    schema: "workbench-spec/1",
    id: specIdFor(id ?? boardKey),
    surface: "dashboard",
    domain: kind === "external" ? "platform" : "facet",
    title: name,
    subtitle: desc,
    sources: url ? { page: url } : {},
    groups,
  };
}

/** Back-compat alias used before the data widgets existed (iframe-only shell). */
export function legacyWorkbenchSpec({ id, title, description, href, kind } = {}) {
  if (!embedUrl(href)) return undefined;
  return platformBoardSpec({ key: `builtin:${id}`, id, title, description, href, kind });
}
