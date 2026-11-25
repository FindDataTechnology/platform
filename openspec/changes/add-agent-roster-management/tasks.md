# Tasks

## 1. 偏好与投影（服务端基础）

- [x] 1.1 `db.js` 增加一对 cell 级偏好读写 `getHiddenAgents()` / `setHiddenAgents(ids)`：键 `catalog.hiddenAgents`，
      写入排序去重、空数组走 `setPreference(key, null)` 清除。验证：`node --test` 单测覆盖「存→读一致」「空数组清除键」「重复 id 去重」。
- [x] 1.2 `catalog.js` 的 `getCatalogFor(user)` 在现有 `roles` 过滤后叠加请求者隐藏集过滤（按 **catalog id** 匹配，
      `local` 永不隐藏），`serialize()` 形状不变。验证：单测构造三条条目 + 隐藏其中一条，断言其余两条 `JSON.stringify` 与隐藏前逐字节一致。
- [x] 1.3 断言派发面不受影响：`getChatAgentEntries()` 在隐藏后仍返回被隐藏条目。验证：单测写偏好后调用 `getChatAgentEntries()`，断言条目数不变。

## 2. 路由（新增两条读/写面）

- [x] 2.1 新建 `server/routes/agent-roster.js`，实现 `GET /api/agent/hidden`（返回 `{ hidden: string[] }`）
      与 `PUT /api/agent/hidden`（收完整集合，校验非空字符串、拒绝 `local`、去重，成功后 `broadcast({type:"catalog_changed"})`）。验证：`node --test` 路由单测覆盖 200 / 400(非字符串) / 400(含 local) / 幂等重放。
- [x] 2.2 同文件实现 `GET /api/agent/usage?days=7`：身份解析沿用本仓既有方式；auth-on 且无身份 → 401；
      按 `user_email` 过滤（auth-off 不过滤），按 `agent_id` 分组返回 `{ windowDays, rows: [{agentId, turns, lastUsedAt}] }`。验证：路由单测造三行不同 user/agent，断言只返回请求者的行。
- [x] 2.3 `server/usage-telemetry.js` 增加按 agent 的聚合函数（与 `packUsageAggregate` 同表同窗口），
      不改既有函数。验证：单测断言与既有 `packUsageAggregate` 在相同数据上回合总数一致（两口径同源自证）。
- [x] 2.4 在 `server.js` 注册新路由模块。验证：启动后 `curl /api/agent/hidden` 返回 `{hidden:[]}`（auth-off 环境）。

## 3. 前端清单

- [x] 3.1 新建清单组件（如 `web/src/components/agents/AgentRosterView.tsx`）：读 `/api/catalog` 按来源分组、
      读 `/api/agent/usage` 填用量列、读 `/api/agent/hidden` 标注隐藏态；用量读面失败时两列显示「未知」而非 0。
      验证：组件单测（mock fetch）覆盖「有数据」「用量失败→未知」「空清单」三态。
- [x] 3.2 行内四动作接既有写路径：隐藏/恢复 → `PUT /api/agent/hidden`；调整资源 → 复用 `OverlayPanel`；
      复制为我的预设 → `POST /api/agent/presets`（以源角色 persona/资源为初值）；查看修订 → `<Link to="/tuning">`。
      每个动作结果逐条如实回执（成功/失败原因），失败不留静默。验证：单测断言动作失败时该行出现错误文案且状态不变。
- [x] 3.3 把清单挂进 `AgentMarketPage` 的 `mine` 分支，位于「已安装」与「我的创作」之间；不新增路由、不改 layout 注册表。
      验证：既有 e2e 的 `agent-market-panel-mine` 仍通过，新增一条断言「我的智能体」分区可见。
- [x] 3.4 「已隐藏（N）」分区 + 一键恢复。验证：单测隐藏两条后分区显示计数，恢复一条后计数减一且行回到主列表。

## 4. 端到端与回归

- [ ] 4.1 真机验收（`platform.finddatatech.cloud`，`aloadtree@gmail.com`）：隐藏一个包角色 → 选人器消失、清单进「已隐藏」；
      恢复 → 立即回来；全过程中该包仍为已安装、同包其他角色仍可选。验证：截图 + 猫 kubectl/pod 日志无 `Unknown agent preset`。
- [ ] 4.2 绑定不受影响验收：对一个被某定时任务绑定的角色执行隐藏，等该任务下一次触发，确认回合正常完成。
      验证：`/trace` 或任务详情里的回合结果为 ok，且无 preset 解析错误。
- [x] 4.3 外部消费者面回归：`curl /api/catalog` 与 `GET /api/ops/pack-usage`（带 ops token）形状不变。
      验证：两次 curl 的 JSON 键集与变更前一致（集合可因本人隐藏而变小）。
- [x] 4.4 单元/组件测试全绿（受影响文件级），`openspec validate add-agent-roster-management` 与 `openspec validate --specs` 均通过。

## Workflow follow-up

- 实施完成后：`openspec archive add-agent-roster-management`（会先 sync delta 到 `openspec/specs/`）。
- 归档后：`git push` 到 GitHub 写入口，等镜像同步到 Gitee（ArgoCD 只读 Gitee）。
- 可选后续（非本变更）：`agentsPage.*` 死 i18n 键清理；「智能体」一词在包/角色两义上的命名收口。
