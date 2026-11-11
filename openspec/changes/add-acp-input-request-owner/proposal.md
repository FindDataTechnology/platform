## Why

输入请求卡片（`add-input-request-cards`，2026-11-11 已归档并上产）在 dsh 上闭环：owner 由 per-user profile 注入，真实模型 → 调 `request_input` → 挂起 → 作答 → 回灌，生产冒烟全绿。

**ACP 系 harness 仍缺一条腿**，且不是代码 bug，是身份来源缺失：

- ACP 只能经 `session/new` 的 `mcpServers` 拿 http 服务器，没有 stdio 挂载、也没有 `userQuestions` seam。平台侧那条 http 挂载（`/api/mcp/input-request/mcp`）要求三个头：共享令牌、`x-input-request-owner`、`x-input-request-session`——owner 为空宁可不给工具，也不落一行没人能答的记录。
- `agent-runner/manager.js` 只在 `INPUT_REQUEST_MCP_URL` + `_TOKEN` + `_OWNER_EMAIL` **三者都配**时才把那行挂进 spawn spec；今天生产**一个部署都没配**，`platform-secrets` 里也没有 `INPUT_REQUEST_MCP_TOKEN`，所以端点在线上是 404 `not_configured`（fail-closed，符合设计）。
- 为什么一直没配：descriptor 不带部署者身份，`INPUT_REQUEST_OWNER_EMAIL` 只能由**整个 runner 部署**点名一个固定邮箱——同一个 runner 上所有 ACP agent 的卡都会寄给同一个人。这不是「顺手配一下」能接受的语义，所以 design 的 Open Questions 明确写着：要让 runner-carried 的 ACP agent 自动拿到 owner，需要 registry descriptor 增 `deployer_email`，**那是另一条变更**。本条变更就是它。

已证的部分（2026-11-11 深夜，生产镜像 `sha-f34ed77` 内，临时库）：把生产镜像的 `server/input-request-http.js` 直接 mount 起来用真 MCP client 打——无 owner → 400、错令牌 → 401、`initialize` → 200、`tools/list = [request_input]`、`tools/call` 落行 pending → 按 owner 作答 → 工具返回 `{state:"answered", values}`。**传输面全通，缺的只是「owner 从哪来」**。

## What Changes

- **部署时把部署者身份写进 descriptor**：`composeDescriptor(...)` 增 `deployerEmail`（规范化为小写邮箱），写进 registry agent entry 的 `metadata`；来源是触发部署的会话身份（pack 创建者/所有者/admin 的既有鉴权上下文），不是请求体里的任意字段——**不可由调用方自述**。
- **runner 优先用 descriptor 的部署者身份**：`agent-runner/manager.js` 的 ACP 分支在挂 `input-request` 那行时，owner 取值顺序改为 `descriptor.deployerEmail → INPUT_REQUEST_OWNER_EMAIL`（部署级兜底保留，给「一把钥匙管全 runner」的既有姿态），两者都空则仍不挂该工具（degrade open，不变）。
- **平台侧开关显式化**：`INPUT_REQUEST_MCP_TOKEN` 进 `platform-config`/`platform-secrets`（由部署清单决定），未配时端点保持 404——不改成「默认开」。
- **ACP 真机验收**：在一个 harness=`acp-claude-code` 的部署上完成一次真实输入请求（工具挂起 → 作答 → 返回），全程不经 `userQuestions` seam。这是 `add-input-request-cards` 任务 6.2 的最后一项 (b)。

不做的事：不动 dsh 路径的 owner 解析（per-user profile 注入已闭环）；不引入第二个鉴权判定；不把部署者邮箱写进 descriptor 之外的任何全局状态。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `a2a-agent-serving`: 部署 descriptor SHALL 携带部署者身份（`deployerEmail`），且该值 SHALL 取自部署动作的既有鉴权上下文，MUST NOT 取自调用方可自述的请求字段。
- `input-request-cards`: ACP（runner-carried）agent 的请求归属 SHALL 来自其 descriptor 的部署者身份，部署级 `INPUT_REQUEST_OWNER_EMAIL` 降为兜底；两者皆空 SHALL 不挂该工具。

## Impact

- 代码：`lib/agent-serving.js`（`composeDescriptor` 增字段 + 部署动作把会话身份传下来）、`agent-runner/manager.js`（owner 取值顺序）、`agent-runner/config.js`（保留兜底，注释说明优先级）。
- 数据：registry agent entry 的 `metadata` 多一个键（旧条目无此键 → 行为与今天一致，靠部署级兜底或干脆不挂）。
- 部署：`platform-config` 增 `INPUT_REQUEST_MCP_TOKEN`（值进 secrets）。
- 测试：descriptor 组装的纯函数用例、ACL 分支的 owner 优先级用例、反证（把优先级倒过来 → 用例红）。
- 发布：走 `paas-release` 标准线；验收要在真 ACP 部署上跑（claude-code-acp 在 runner 镜像里，`AGENT_RUNNER_ACP_COMMANDS` 已允许）。
