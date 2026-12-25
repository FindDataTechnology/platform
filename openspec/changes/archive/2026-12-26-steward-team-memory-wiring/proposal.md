---
stories: ["us-steward-digital-twin-brain"]
---

# Proposal: steward-team-memory-wiring — 主理人团队值守岗位接通永忆与知库

## Why

- 平台层 fd-memory（永忆）与知库（OKF wiki + `server/library-mcp.js`）已上线，Tide 七岗位也有 `memory-scopes.json`、岗位令牌与 `acp-obligations` 挂载；但主理人团队 `packs/facet-steward-team/manifest.json` 五个岗位的 `resources.mcpServers` 全是 `[]`，manifest 与官方种子没有 `memory` 声明、没有 `mcpServers` 声明；`scripts/steward-duty-run.mjs` 起 ACP 回合时也没注入岗位令牌，平台义务 MCP 门（无令牌不出行）永远不满足。
- 结果：主理人团队值守每轮都是“失忆”的——读不到上一轮结论与 owner 偏好，也不把判词写回永忆/知识库，报告只落 JSON 文件。用户明确追问 agent/packs 维度的知识库与记忆机制是否建好，需要把值守链路接通成真实可用的读-写闭环。

## What Changes

1. **pack 声明（pack 维度）**：`packs/facet-steward-team/manifest.json` 与 `docs/fleet-templates/facet-steward-team.seed.json` 增加 `memory` 五轴声明（`store.home="fleet"`、`read.scope="own+shared"`、`read.budget=1200`、`write.authority="private"`、`process` 蒸馏配置）与顶层 `mcpServers` 声明（`fd-memory` 读写/交接工具、`fd-knowledge` 检索/读取工具）；五岗 `resources.mcpServers` 引用上述 `registryName`（steward/planner/strategist/scribe 挂两者，scout 挂知库）。
2. **agent 维度隔离**：每岗按 `d/facet-steward-team/<agent>` 命名空间取岗位令牌（`~/.facet/steward-duty/role-tokens.json`，0600，可由 `STEWARD_ROLE_TOKENS_PATH` 覆盖；缺文件/缺角色令牌不伪造）；运行器把令牌注入目标 harness 对应 env（`YONGYI_TOKEN_<HARNESS>` / `FACET_MEMORY_TOKEN`），让 `facet/cli/acp-obligations.mjs` 的平台义务 MCP 门为 ACP 会话挂上 fd-memory 与 library。
3. **读写闭环桥** `lib/steward-memory-bridge.js`（纯函数 + 可注入 fetch/openSession）：
   - 轮前 recall：按 duty + role 向 fd-memory 查最近值守页、向知库检索相关条目，生成有界（≤ budget）的“记忆与知识上下文”块注入 duty prompt；服务失败/无令牌只记 `skipped`，不伪造内容、不阻断值守。
   - 轮后 record：仅对 `validateDutyOutput` 通过的 `healthy|issue` 报告写一条结构化永忆页（含 `reportPath`、status、summary、changes 摘要），写入角色命名空间；写入失败记入报告元数据，不翻转判词。
4. **运行器接线**：`lib/steward-duty-workflow.js` 的共享 round 增加 `memoryContext` 注入与 `memory:{wired,recalled,written,skipped}` 报告元数据；`scripts/steward-duty-run.mjs` 默认启用（`--no-memory` 可关），未配置令牌时报告 `wired:false,reason:"no-role-token"` 且照常完成只读值守；文档 `docs/facet-steward-team.md` 更新记忆/知识接线与令牌铸造方法。
5. **测试** `test/steward-team-memory-wiring.test.mjs`：声明校验（manifest/seed 一致、memory 五轴合法、mcp 引用合法）；recall/record 用注入 fetch 断言请求形状与失败降级；openSession env 断言令牌注入；不连真 fd-memory/知库。

## 判据（负例自证）

- `memory` 声明违反五轴（如 `store.home` 写路径、`schema.key_by` 不在闭集）→ pack 校验报错，`node scripts/test-facet-steward-team.mjs` 红。
- 无令牌/无 role-tokens 文件：报告 `memory.wired=false` 且 reason 明确，round 仍按原退出码结束，绝不声称已挂载。
- fd-memory/知库不可达：recall 结果为空并记录 skipped，prompt 无不存在的记忆内容；record 失败不把 issue/healthy 改判，也不把 failed 写成 healthy。
- `status=unknown` 或契约未通过：不写永忆页（不把 unknown 当记录归档）。

## Stories

- `us-steward-digital-twin-brain`：主理人团队是个人数字分身的大脑（全景记忆 + 偏好 + 委托）；本 change 让五岗值守的 pack 声明与运行时接通永忆/知库，值守结论可累积、可检索、可回读。

## 不做

- 不改 fd-memory/知库服务端实现与 PG schema（用既有 HTTP/MCP 面与 namespace）。
- 不开放任何写系统操作（`watch.act` 另立 `steward-watch-act`）。
- 不做全量历史记忆回灌/迁移；只做每轮值守的 recall + record 最小闭环。