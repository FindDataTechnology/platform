// ── 萬星词元（Ciyuan）只读 MCP 桥接（stdio）─────────────────────────────────
//
// 为什么是 FACET 侧桥接而不是直接用 sub2api 内置 MCP：sub2api 的 /api/v1/mcp
// 只认 OAuth access token，且 token TTL 仅 10 分钟并轮换 refresh token，静态
// mcp.json 无法自刷新；这里复用 FACET 已有的只读 admin credential boundary
// （fd-payments gateway-admin），只暴露只读投影，不复制计费真源，也不读凭据 env。
//
// 工具（5 个，全部只读）：
//   ciyuan_get_dashboard        全站经营概览（stats）
//   ciyuan_get_ops_overview     全站运维健康（ops overview）
//   ciyuan_list_groups          分组只读清单（白名单投影）
//   ciyuan_list_accounts        账号池只读分页（白名单投影，不含凭证）
//   ciyuan_get_runtime_status   服务健康探针 + 本地部署 recipe 元信息（不读 .env 内容）
//
// 写操作（改余额、建 key、改分组/账号、语音凭证等）仍只在词元工作台完成。

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createGatewayAdmin } from "../fd-payments/src/index.js";
import { inspectLocalRecipe, readCiyuanRuntimeStatus } from "../facet/ciyuan-observability.js";

export const TOOLS = [
  {
    name: "ciyuan_get_dashboard",
    description:
      "读取萬星词元全站经营概览（今日请求/实际扣费/用户与 API Key 计数等 dashboard stats）。只读。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "ciyuan_get_ops_overview",
    description: "读取萬星词元全站运维健康概览（账号可用性、并发、错误率等 ops dashboard overview）。只读。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "ciyuan_list_groups",
    description: "列出萬星词元的所有分组（id/name/platform/status/倍率）。只读白名单投影。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "ciyuan_list_accounts",
    description: "分页列出萬星词元账号池的只读摘要（id/name/platform/type/status/schedulable/优先级/并发/倍率，不含任何凭证）。",
    inputSchema: {
      type: "object",
      properties: {
        page: { type: "integer", minimum: 1, maximum: 100000, description: "页码，默认 1" },
        pageSize: { type: "integer", minimum: 1, maximum: 100, description: "每页条数（1-100），默认 20" },
        lite: { type: "boolean", description: "是否使用 lite 投影，默认 true" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "ciyuan_get_runtime_status",
    description:
      "读取萬星词元健康探针与本地部署 recipe 的只读元信息（状态目录、.env 权限、二进制、launchd 运行态；绝不读取密钥内容）。只读。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
];

function textOut(data) {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

function errOut(message) {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/**
 * 建 MCP server 实例（不连接 transport，方便单测与 in-memory 客户端复用）。
 * `admin` 默认走 fd-payments gateway-admin（credential boundary）；测试可注入假实现。
 */
export function createCiyuanMcpServer({
  admin = createGatewayAdmin(),
  env = process.env,
  runtimeStatusFn = null,
} = {}) {
  const server = new Server({ name: "ciyuan-admin", version: "0.6.0" }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args = {} } = req.params ?? {};
    try {
      if (name === "ciyuan_get_runtime_status") {
        const status = runtimeStatusFn
          ? await runtimeStatusFn({ env })
          : await readCiyuanRuntimeStatus({ env, localRecipeFn: inspectLocalRecipe });
        return textOut(status);
      }
      if (admin.degraded?.()) {
        return errOut("SUB2API_ADMIN_KEY 未配置：请在 FACET broker 环境配置词元只读管理凭据。");
      }
      switch (name) {
        case "ciyuan_get_dashboard":
          return textOut(await admin.readDashboardStats());
        case "ciyuan_get_ops_overview":
          return textOut(await admin.readOpsOverview());
        case "ciyuan_list_groups":
          return textOut({ items: await admin.listGroupsOverview() });
        case "ciyuan_list_accounts": {
          const page = clampInt(args?.page, 1, 1, 100000);
          const pageSize = clampInt(args?.pageSize, 20, 1, 100);
          const lite = args?.lite !== false;
          return textOut(await admin.listAccounts({ page, pageSize, lite }));
        }
        default:
          return errOut(`unknown tool: ${name}`);
      }
    } catch (err) {
      return errOut(err?.message || "tool failed");
    }
  });

  return server;
}

const launchedDirectly = (() => {
  try {
    return Boolean(process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href);
  } catch {
    return false;
  }
})();

if (launchedDirectly) {
  const server = createCiyuanMcpServer();
  await server.connect(new StdioServerTransport());
}
