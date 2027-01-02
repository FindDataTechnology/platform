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
  // Facet 观测看板：原 observability.html 的 13 个区块物理下线后逐节迁到 spec，
  // 每个区块一个（或一对）widget，标题与旧页 h2 逐一对应（判据脚本核对），
  // 数据全部走 facet-runtime-observability/obs.* op 回读同源 /api/* 读面。
  "builtin:observability": [
    { op: "runtime.gate-receipts", type: "metric", title: "闸门回执" },
    { op: "runtime.ports", type: "table", title: "本地端口", columns: [["name", "组件"], ["port", "端口"], ["state", "状态"], ["serves", "作用"]] },
    { op: "runtime.harness", type: "table", title: "Harness 目录", columns: [["name", "Harness"], ["model", "模型"], ["priority", "优先级"]] },
    { op: "obs.workstations", type: "table", title: "数字工位墙（固定席位）", columns: [["seat", "席位"], ["state", "状态"], ["mode", "模式"], ["change", "任务"], ["since", "已过"], ["last", "最近事件"]] },
    { op: "obs.blueprints", type: "table", title: "蓝图进度与预计完成时间", columns: [["name", "蓝图"], ["stories", "故事"], ["changes", "change 完成"], ["cards", "卡 done/total"], ["slots", "在跑席位"], ["actionable", "可推进"], ["eta", "预计完成"]] },
    { op: "obs.bdd", type: "metric", title: "BDD 验收覆盖" },
    { op: "obs.bdd.missing", type: "table", title: "BDD 未完整覆盖故事", columns: [["row", "产品 / 故事"], ["declared", "场景声明"], ["missing", "缺声明场景"], ["verdict", "判定"]] },
    { op: "obs.harness", type: "table", title: "规范驱动 Harness 层", columns: [["metric", "指标"], ["value", "数值"]] },
    { op: "obs.runtime", type: "table", title: "L1 · Facet 平台运行时", columns: [["metric", "指标"], ["value", "数值"]] },
    { op: "obs.retro", type: "table", title: "Tide 收尾与质量（L3）", columns: [["metric", "指标"], ["value", "数值"]] },
    { op: "obs.eval", type: "table", title: "Tide 评测 v2 · 节拍 / 质量 / 成本", columns: [["bucket", "日期"], ["done", "完成卡"], ["cycle", "周期中位(min)"], ["gate", "代码级 gate 通过"], ["sessions", "会话"], ["stale", "stale 回收"], ["attributed", "归因槽时/卡"], ["effective", "归因剔 stale"]] },
    { op: "obs.observation", type: "table", title: "统一观测 · bench_obs", columns: [["bucket", "日期"], ["done", "完成卡"], ["sessions", "会话数"], ["gate", "代码级 gate 通过"], ["attributed", "单卡归因槽时"], ["effective", "归因剔 stale"]] },
    { op: "obs.capability", type: "table", title: "能力装配自迭代闭环（L4）", columns: [["capability", "能力"], ["selected", "入选"], ["executed", "执行"], ["passRate", "验收通过率"], ["tokens", "实测均摊 tokens"], ["deviation", "成本偏差"], ["deferred", "deferred 无匹配/预算/上限"], ["excluded", "权限排除"]] },
    { op: "obs.goals", type: "table", title: "目标驱动自迭代（Goal Loop）", columns: [["goalId", "目标"], ["title", "标题"], ["status", "状态"], ["round", "当前 round"], ["candidates", "候选 / 轮次"], ["pause", "暂停原因"]] },
    { op: "obs.narratives", type: "table", title: "持续工作叙事（Work Narrative）", columns: [["id", "叙事 ID"], ["kind", "类型"], ["status", "状态"], ["title", "标题"], ["unread", "未读"]] },
    { op: "obs.collab", type: "metric", title: "长期协作指标" },
    { op: "obs.collab.detail", type: "table", title: "长期协作指标明细", columns: [["metric", "指标"], ["family", "族"], ["value", "值"], ["status", "状态"]] },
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
  // 机队运维看板（establish-tide-ops-capability）：本机渲染的机器面，数据只走
  // tide-ops-capability 的读 op —— 与 ops-cli 同一批读函数，不另造数字、不开公网面。
  "builtin:fleet": [
    { op: "ops.board.summary", type: "metric", title: "机队判定" },
    { op: "ops.board.machines", type: "table", title: "逐台机器（离线在前、最久没动静在前）", columns: [["node", "机器"], ["platform", "系统"], ["state", "状态"], ["since", "心跳 age"], ["last", "最近事件（age）"], ["note", "注意"]] },
    { op: "ops.board.signals", type: "table", title: "需要处理（判定项）", columns: [["level", "等级"], ["item", "项"], ["evidence", "证据"], ["action", "该做什么"]] },
    { op: "ops.board.retired", type: "table", title: "退役在册（结案留痕，不是删证据）", columns: [["node", "机器"], ["since", "退役于"], ["note", "原因"]] },
  ],
});

/** Every platform board key carries an ability when it has data widgets. */
export const BOARD_ABILITY = Object.freeze({
  "builtin:observability": "facet-runtime-observability",
  "builtin:connector": "facet-connector-hub",
  "builtin:artifacts": "facet-artifact-ledger",
  "builtin:tide-sprint": "facet-tide-sprint",
  "builtin:tide-human-board": "facet-tide-sprint",
  "builtin:fleet": "tide-ops-capability",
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

function dataWidget(_boardKey, ability, entry) {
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
          text: `${desc}${desc ? "\n\n" : ""}本看板按 workbench-spec/1 定义，整页由 spec 渲染：数字来自 ability op 读面（失败显示错误态与原因，不画 0，空表说清"表在、内容没导入"）。${
            url
              ? "原手写页不再内嵌——它退为右上角的「打开完整页面」外链，只承担页面级交互，看板本身不依赖它的渲染。"
              : "原手写页已物理删除，全部区块都由这里的 spec widget 承载。"
          }`,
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
