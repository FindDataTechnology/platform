// ── 资源 × 动作 目录（agent-rbac us-rbac-api-projection 的单一事实来源）──────
//
// 投影（人类视图 / Agent 视图 / MCP 工具）全部从这里读「资源 + 动作 + 入参 schema」，
// 所以 MCP 工具的入参形状来自资源动作定义，而不是某个 MCP server 自己说了算；
// 换一个 server 只换投递通道，不改变对外能力形状。

export const RESOURCE_CATALOG = Object.freeze([
  {
    resource: "api:/api/mypacks",
    title: "我的 packs",
    kind: "api",
    actions: {
      read: { label: "查看", schema: { type: "object", properties: {}, additionalProperties: false } },
      create: {
        label: "创建",
        schema: {
          type: "object",
          properties: { id: { type: "string" }, name: { type: "string" } },
          required: ["id", "name"],
        },
      },
      delete: {
        label: "删除",
        schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      },
    },
  },
  {
    resource: "api:/api/rbac/policies",
    title: "权限策略",
    kind: "api",
    actions: {
      read: { label: "查看", schema: { type: "object", properties: {}, additionalProperties: false } },
      create: {
        label: "新建",
        schema: {
          type: "object",
          properties: { id: { type: "string" }, resource: { type: "string" }, actions: { type: "array", items: { type: "string" } } },
          required: ["id", "resource", "actions"],
        },
      },
      delete: {
        label: "撤销",
        schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      },
    },
  },
  {
    resource: "tool:fd-erp-ledger-mcp.query_balance",
    title: "账本余额",
    kind: "tool",
    toolName: "erp_query_balance",
    actions: {
      call: {
        label: "查询余额",
        schema: {
          type: "object",
          properties: { account: { type: "string" } },
          required: ["account"],
        },
      },
    },
  },
  {
    resource: "tool:fd-erp-ledger-mcp.post_event",
    title: "账本记账",
    kind: "tool",
    toolName: "erp_post_event",
    actions: {
      call: {
        label: "记一笔",
        schema: {
          type: "object",
          properties: { account: { type: "string" }, amount: { type: "number" }, memo: { type: "string" } },
          required: ["account", "amount"],
        },
      },
    },
  },
  {
    resource: "dashboard:*",
    title: "看板（复合资源）",
    kind: "dashboard",
    actions: {
      read: { label: "查看看板", schema: { type: "object", properties: { dashboardKey: { type: "string" } }, required: ["dashboardKey"] } },
      update: { label: "编辑看板", schema: { type: "object", properties: { dashboardKey: { type: "string" } }, required: ["dashboardKey"] } },
      call: { label: "刷新/执行看板", schema: { type: "object", properties: { dashboardKey: { type: "string" }, widgets: { type: "array", items: { type: "string" } } }, required: ["dashboardKey"] } },
    },
  },
  {
    resource: "dashboard:self:*",
    title: "个人工作台",
    kind: "dashboard",
    actions: {
      read: { label: "查看个人工作台", schema: { type: "object", properties: {}, additionalProperties: false } },
      update: { label: "保存个人布局/组合", schema: { type: "object", properties: {}, additionalProperties: false } },
    },
  },
  {
    resource: "dashboard:team:*",
    title: "团队看板模板",
    kind: "dashboard",
    actions: {
      create: { label: "发布团队模板", schema: { type: "object", properties: { templateId: { type: "string" } }, required: ["templateId"] } },
      update: { label: "更新团队模板", schema: { type: "object", properties: { templateId: { type: "string" } }, required: ["templateId"] } },
    },
  },
  {
    resource: "fs:/srv/data/*",
    title: "数据目录",
    kind: "fs",
    actions: {
      read: { label: "读取", schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
      update: { label: "写入", schema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
    },
  },
  {
    resource: "api:erp-ledger/query_balance",
    title: "ERP 查余额",
    kind: "business-api",
    actions: {
      read: { label: "查询余额", schema: { type: "object", properties: { account: { type: "string" } }, required: ["account"] } },
    },
  },
  {
    resource: "api:erp-ledger/post_journal",
    title: "ERP 记账",
    kind: "business-api",
    actions: {
      update: { label: "过账", schema: { type: "object", properties: { account: { type: "string" }, amount: { type: "number" } }, required: ["account", "amount"] } },
    },
  },
]);

export function catalogEntry(catalog, resource) {
  return (Array.isArray(catalog) ? catalog : []).find((e) => e.resource === resource) ?? null;
}