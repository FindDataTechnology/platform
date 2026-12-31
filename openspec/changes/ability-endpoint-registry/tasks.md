# tasks — ability-endpoint-registry

- [x] `facet/cli/ability-endpoints.mjs`：`ability-endpoints/1` 注册表（来源优先级 / 归一 / 坏注册表不猜）+ 单测 10 条
- [x] `acp-obligations.mjs` / `platform-connections.mjs`：义务行优先注册表端点、回落本机路径、无密审计字段 + 单测
- [x] `work-mcp.mjs`：`buildPlatformObligationsPlan`（注册表 → harness 传输行，cdp/gate 开关）+ 单测
- [x] `work-session.mjs`：plain/capset 卡合并平台义务 MCP 行进 session/new（pack 卡不重复）+ 线级测试（fake ACP 捕获 session/new）
- [x] `acp-mcp-rows.mjs`：车道名映射（doubao-acp/claude-acp/codex-acp；doubao-cdp 保持 unknown）
- [x] `stdio-mcp-env.mjs`：win32 stdio 行基础系统 env（白名单 12 项；非 win32 为 []）+ 单测
- [x] 真机横向铺：Mac tailnet 网关（fd-memory/library 两 server）+ 三台 Windows 节点注册表文件与 dist（`6EF7ADAEE928` → 合并 main 后 `CC5954AA1CBD`）
- [x] 真机纵切：卡 r2（`6EF7ADAEE928`）与 r3（`CC5954AA1CBD`，合并 main 后）均 4/4 验收项 pass（见 `docs/verification/ability-endpoint-registry.md`）
- [x] `openspec validate ability-endpoint-registry --strict` 通过
