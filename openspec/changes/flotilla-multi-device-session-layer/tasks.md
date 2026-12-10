# Tasks

## 1. Flotilla 模块骨架与 acpx 引用

- [x] 1.1 创建 `paas/agent-runner/flotilla/` 目录结构（`adapter.mjs`、`store.mjs`, `lease-binding.mjs`, `manifest.mjs`, `index.mjs`），验证 `ls` 目录存在
- [x] 1.2 在 `package.json`（或 workspace manifest）添加 acpx npm 依赖 `acpx@0.23.0`（pin 版本）。**声明已落 `package.json`（`dependencies.acpx = "0.23.0"`，exact），install 待环境轮**（本机无网络；lockfile 由真机 `pnpm add -w acpx@0.23.0` 生成并提交）
- [x] 1.3 `flotilla-manifest.json` 写入 acpx 版本、flotilla 版本、支持的 acpx profile 列表，`cat` 验证 JSON 合法

## 2. 会话存储（多主机、租户隔离）

- [x] 2.1 设计 SQLite 表 `flotilla_sessions`（列：`tenant_id`, `cell_id`, `task_address`, `acpx_record_json`, `acp_session_id`, `lease_id`, `lease_version`, `heartbeat_ts`, `status`, `event_log_ptr`），`sqlite3` 建表成功
- [x] 2.2 实现 `store.mjs`：`getSession(key)`, `upsertSession(key, record, leaseVersion)`, `deleteSession(key)`, `listSessions(tenant_id, cell_id?)`，单测通过（`node --test`）
- [x] 2.3（实现半）实现 Postgres 兼容层（`store.mjs` 内 `createPostgresStore`，别名 `createPgStore`，同接口 `getSession` / `upsertSession` / `deleteSession` / `listSessions`）；`flotilla-store-pg.test.mjs` 用 fake pg client 跑通四态 + fencing。**实库建表与同一套测试上 `guangzhou-xinru` 仍待环境轮**（见 BLOCKED 表）
- [x] 2.4 导出/导入：`exportSession(key) -> JSON`, `importSession(json, targetKey)`，圆周验证导入后 `getSession` 字段一致

## 3. 租约绑定与跨主机 resume

- [x] 3.1 `lease-binding.mjs`：`bindSessionToLease(sessionKey, leaseId, leaseVersion)`, `heartbeat(sessionKey, leaseVersion)`, `onLeaseExpired(sessionKey) -> interrupted`, `onLeaseTakenOver(sessionKey, newLeaseId, newLeaseVersion) -> resumeOnNewHost`，单测覆盖四态流转
- [x] 3.2 Stale-owner fencing：`upsertSession` 内核校验 `leaseVersion` 单调递增，旧版本写入返回结构化冲突错误，测试用两个并发写入验证
- [x] 3.3 实现跨主机 resume 逻辑：读取记录 → 启动 acpx queue owner（`createSharedAcpRuntime`） → `session/resume` with saved `acpSessionId` → 回放偏好；agent 不支持 resume 抛 `SessionResumeRequiredError`，测试用 mock agent 验证
- [x] 3.4 租约过期/接管事件监听器：`lease-events.mjs` 订阅 `work-claim-lease` 事件（`turn-claim-store` 的 `emit` / `fleet_claim` 广播 / EventEmitter 测试总线），触发 3.1 状态机；`flotilla-lease-events.test.mjs` 用 fake bus 跑通 bound→heartbeat→interrupted→resumed→closed 四态与接管后旧主拒绝。生产接线随 9.3 切流启用（默认 `FLOTILLA_ENABLED=0` 不接，旧车道不变）

## 4. acpx 适配器（pin 版本、隔离面）

- [x] 4.1 `adapter.mjs` 导出 `FlotillaAcpxAdapter` 仅暴露：`createSession(spec)`, `sendPrompt(sessionId, prompt, opts)`, `cancel(sessionId)`, `setMode(sessionId, mode)`, `setConfig(sessionId, key, value)`, `probe(sessionId)`, `subscribeEvents(sessionId, handler)`，类型定义完整
- [x] 4.2 配置 acpx 权限策略：`--approve-all`（对应 `AGENT_RUNNER_ACP_PERMISSION=allow`），usage 取 `session/prompt` 响应 `usage.totalTokens`，单测验证
- [ ] 4.3 运行 acpx conformance suite（`pnpm --filter acpx run conformance:run`）全绿，记录版本与产物
- [x] 4.4 对接本项目 contracts suite（`scripts/lib/dsh-contracts/contracts.mjs`）跑通，确认 ACP 线协议无回归
  - 2026-12-10 主控实跑：`node scripts/dsh-contracts.mjs` → **22/22 PASS**（含新增 ㉒ flotilla session layer）。首跑曾 FAIL：worker 自己的断言把 v2→v3 接管写成期待 `active`，而状态机定义接管为 `resumed`；修断言（不是修实现）后全绿。

## 5. Doubao profile 注册与真机枪

- [x] 5.1 `flotilla-manifest.json` 扩展表加入 `doubao`：`argv: ["doubao", "acp", "serve"]`, `acpCredentialEnv: ["ACPX_AUTH_ANTHROPIC"]`（按实际 BYOK key 命名），`cat` 验证
- [ ] 5.2 真机枪脚本 `scripts/flotilla-doubao-real-gun.mjs`：`flotilla --agent 'doubao acp serve' -s test-task --timeout 60 "读取 CPI_YOY @ 2024-02-01"`，验证：① acpx 启动 doubao 进程 ② ACP 握手成功 ③ 返回真实数据 ④ exit 0
- [x] 5.3 验证 `ACPX_AUTH_*` 环境变量正确注入子进程（打印子进程 env 子集，确认 BYOK key 到位）

## 6. Tide worker pool 接入

- [x] 6.1 `server/worker-slots.js`：worker 启动时创建 flotilla session，绑定 `task_claims.lease_id`，回合执行走 `FlotillaAcpxAdapter.sendPrompt`
- [x] 6.2 回合完成/取消/超时 → 更新 session 状态、心跳、事件日志指针，lease heartbeat 同步
- [x] 6.3 worker 退出/重启 → session 状态 `interrupted`，等待租约接管；新 worker 接管同一 lease → 自动 resume（复用 3.3）
- [ ] 6.4 新波次（`tide dispatch`）全程在 flotilla 跑通：dispatch → claim → 实施岗回合 → 验收岗证据 → merged，端到端绿

## 7. Harness catalog 迁移与 acp.js 退役

- [x] 7.1 `lib/harness-catalog.json`：execute 段改为单条 `flotilla`（`adapter: "flotilla"`），保留 install 段（skills dir、mcp file）供 pack 安装矩阵；`cat` 验证结构
- [ ] 7.2 `harness-delivery-matrix` 自检跑通：flotilla 四面（skills/toolface/capture/recall）均为 `present` 且有证据路径（acpx conformance、真机枪、contracts suite）
- [ ] 7.3 删除 `paas/agent-runner/harness/acp.js`、`paas/agent-runner/harness/acp-config-dir.js`，确认无残留 import（`grep -r "acp.js" paas/agent-runner` 空）
- [ ] 7.4 更新 `tide-coding-fleet` pack manifests：实施岗 `harness: "flotilla"` 或 `flotilla:claude-code`/`flotilla:doubao`
  - 目标文本已定位但**在 paas 仓之外**：`/Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles/manifest.json`，`agents[id=tide-implementer].serving.harness = "claude-code"`（2026-12-10 第 116 行）。未改：① 属外部仓；② 本仓 `server/tide-topology.js` 的 `TIDE_HARNESS_NOT_DECLARED` 门只接受 `claude-code`，且要求 `getHarness(harness).verified.execute === "full"`——flotilla 的 execute 证据要等 5.2 / 4.3 / 7.2 真机转绿，先改 pack 只会让拓扑门变红。解除：上三项转绿后，在 pack 仓改实施岗 harness，并同步放宽 `tide-topology` 接受集合。

## 8. 版本 pin 与发布护栏

- [x] 8.1 `.openspec.yaml`（或 change 根目录）加入 `acpx_version: "0.23.0"`，archive 时随 change 写入
- [ ] 8.2 升级 acpx 的 CI 门：`pnpm run acpx:upgrade-check` → 跑 conformance + contracts 双绿 → 更新 manifest + `.openspec.yaml` → 提交
  - 本机可实现半已完成：`scripts/acpx-upgrade-check.mjs` + `package.json` 入口 `acpx:upgrade-check`——断言 manifest 与 `.openspec.yaml` 两处 pin 同值、跑 contracts 套件，conformance 只输出 `requires-real-machine` 结构化提示（不代跑）；`flotilla-upgrade-check.test.mjs` 用 fake runner 证明 pin 或 contracts 任一红即非零退出。**未勾**：conformance 真绿（4.3）与 CI 接线仍需真机/环境轮。
- [x] 8.3 文档：`docs/flotilla-session-layer.md` 写明架构（store / lease-binding / adapter 三层 + 事件订阅）、pin 策略（两处同值 + 升级门）、doubao 注册（argv + `ACPX_AUTH_ANTHROPIC`）、真机枪命令、`FLOTILLA_ENABLED` 回滚开关

## 9. 回滚与并行跑通验证

- [x] 9.1 环境变量 `FLOTILLA_ENABLED=1` 控制新旧路径，默认 0（旧 acp.js）；验证两套可独立跑
- [ ] 9.2 并行跑：同一 repo 两条波次，一条 `FLOTILLA_ENABLED=1`，一条 `0`，互不干扰，各自完成判据达标
- [ ] 9.3 切换：flip 默认 `FLOTILLA_ENABLED=1`，观察 3 波次全绿，确认后删回滚代码

## 10. 验收与交付

- [x] 10.1 运行 `openspec validate --change "flotilla-multi-device-session-layer" --strict` 全绿
- [ ] 10.2 关键场景 ego 测试：`aloadtree@gmail.com` 登录壹座，派一条真 change 走 flotilla 实施岗，验证：① acpx 会话持久化 ② 杀 worker 进程后再派同 task 自动 resume ③ doubao 真机枪数据正确 ④ 回合证据含 flotilla session id
- [ ] 10.3 归档 change：`openspec archive "flotilla-multi-device-session-layer"`，确认 archived 目录存在

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Handoff to finddata-e9 for tide dispatch execution (this change becomes the implementation target for tide-v2's ACP execution line).
- Verify the archived result in `openspec/changes/archive/YYYY-MM-DD-flotilla-multi-device-session-layer/`.
## 实施状态（2026-12-10，本机回合）

代码面已落盘并通过本机可跑的全部验证；下列未勾项一律是**本机无法验证**，不是"做完了没勾"。
每条给出解除条件，真机/CI 轮照单勾即可。

### 已跑通的复跑命令（本机，Node v26.13.0）

```bash
export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin
node --test agent-runner/test/flotilla-manifest.test.mjs   # 13 pass
node --test agent-runner/test/flotilla-store.test.mjs      # 14 pass, 1 skip (PG 实库, 见 2.3)
node --test agent-runner/test/flotilla-store-pg.test.mjs   #  6 pass (fake pg: 四态 + fencing)
node --test agent-runner/test/flotilla-lease.test.mjs      # 11 pass
node --test agent-runner/test/flotilla-lease-events.test.mjs # 7 pass (fake bus: 四态 + 接管后旧主拒绝)
node --test agent-runner/test/flotilla-adapter.test.mjs    # 13 pass
node --test agent-runner/test/flotilla-turn.test.mjs       # 13 pass
node --test agent-runner/test/flotilla-acp-lane.test.mjs   #  6 pass
node --test agent-runner/test/flotilla-upgrade-check.test.mjs # 6 pass (fake runner: pin/contracts 任一红即非零)
node --test agent-runner/test/flotilla-*.test.mjs          # 90 tests: 89 pass, 1 skip (PG 实库)
node --test lib/harness-catalog.test.js lib/harness-catalog-modules.test.js   # 21 pass
node scripts/flotilla-doubao-real-gun.mjs --print-plan -s test-task "读取 CPI_YOY @ 2024-02-01"  # exit 0
openspec validate --changes flotilla-multi-device-session-layer --strict   # valid=true, issues=[]
```

### BLOCKED(needs-environment)

| task | 为什么本机做不了 | 解除条件 |
|---|---|---|
| 1.2（install 半） | 依赖声明已落 `package.json`（`acpx: "0.23.0"`）；本机无网络，`pnpm install` 与 lockfile 生成做不了 | 有网机器上 `pnpm add -w acpx@0.23.0` 并提交 lockfile；adapter 已按运行时注入写好，装包即生效 |
| 2.3（实库半） | fake pg client 已覆盖四态 + fencing；`guangzhou-xinru` 实库建表与同一套测试需要 PG 服务 + `pg` 客户端（本机无 node_modules） | `FLOTILLA_PG_URL=postgres://… node --test agent-runner/test/flotilla-store.test.mjs`（real-server 用例已写好，无 URL 时 SKIP，不假装通过） |
| 4.3 | `pnpm --filter acpx run conformance:run` 需要 acpx 包本身（同 1.2） | 装包后跑 conformance，把版本与产物路径记进 `see 7.2` 的证据行 |
| 4.4 | contracts 全套需要 `js-yaml` + `better-sqlite3`（本机无 node_modules） | CI 上 `node scripts/lib/dsh-contracts/contracts.mjs`（契约 ㉒ 已写入）；本机只做了 `node --check` |
| 5.2 | 需要装了 `@bytedance/doubao-cli` 且持 `ACPX_AUTH_ANTHROPIC` BYOK 的真机 | 真机上 `node scripts/flotilla-doubao-real-gun.mjs --agent 'doubao acp serve' -s test-task --timeout 60 "读取 CPI_YOY @ 2024-02-01"`，看四步输出 `1-acpx-runtime` / `2-acp-handshake` / `3-real-turn` / `4-exit` 且 exit 0；脚本已写好，`--print-plan` 本机 exit 0 |
| 6.4 | 端到端波次需要真 `tide dispatch`（真事件 + 真 worker 池） | 真机跑一条波次，验 dispatch→claim→实施岗回合→验收岗证据→merged |
| 7.2 | `harness-delivery-matrix` 自检要三份证据路径同时存在：acpx conformance(4.3)、真机枪(5.2)、contracts(4.4) | 上三项各自转绿后跑矩阵自检；catalog 侧四面字段已就位（`present` 由证据决定，不手填） |
| 7.3 | 删除 `acp.js` 会让 9.1 的回滚车道消失（change 自己要求"保留一个 release"） | 9.3 切流并观察 3 波次全绿之后，同一 PR 里删 `acp.js` + `acp-config-dir.js`，`grep -r "acp.js" agent-runner` 为空 |
| 7.4 | `tide-coding-fleet` pack manifests 在外部仓 `/Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles/manifest.json`（实施岗 `serving.harness = "claude-code"`），且 `tide-topology` 的 `TIDE_HARNESS_NOT_DECLARED` 门只接受 `claude-code` + execute-verified | 5.2 / 4.3 / 7.2 真机转绿后，在 pack 仓把实施岗改成 `harness: "flotilla"`（或 `flotilla:doubao`），同步放宽拓扑门接受的 harness 集合 |
| 8.2（conformance 半） | 本机可实现半已完成（脚本 + `acpx:upgrade-check` 入口 + fake-runner 测试）；conformance 需真机已安装 acpx@0.23.0 与真实 agent host | 4.3 转绿后跑 `npm run acpx:upgrade-check`，把全绿 JSON 与 conformance 产物路径记进台账；脚本只报 `requires-real-machine`，不代跑 |
| 9.2 | 需要同一 repo 两条真波次并行（一条 `FLOTILLA_ENABLED=1`、一条 `0`） | 真机双波次，各自判据达标、互不干扰 |
| 9.3 | 切默认值 + 观察 3 波次全绿，且被 10.2 阻塞 | 10.2 全绿后 flip `FLOTILLA_ENABLED` 默认 1，观察 3 波次，再删回滚代码 |
| 10.2 | ego 场景需要 `aloadtree@gmail.com` 登壹座、派真 change、杀 worker 进程 | 真机上按 ①会话持久化 ②杀 worker 后同 task 自动 resume ③doubao 真机枪数据 ④回合证据含 flotilla session id 四步验 |
| 10.3 | 归档必须在上述评审/真机项之后 | 10.2 + 7.2 转绿、评审通过后 `openspec archive`，并核对 `openspec/changes/archive/YYYY-MM-DD-flotilla-multi-device-session-layer/` |

### 落盘位置与 allowlist 偏差（必须披露）

- 任务文本写 `paas/agent-runner/flotilla/`，本仓根目录即 paas，故实际落在 `agent-runner/flotilla/`（`manifest.json` / `manifest.mjs` / `store.mjs` / `lease-binding.mjs` / `adapter.mjs` / `index.mjs`）。
- 任务 1.3 / 5.1 / 7.1 点名 JSON，但 allowlist 只列 `.js/.ts/.tsx/.jsx` 四联；按"同 stem"理解为允许，改了 `lib/harness-catalog.json`（新增 flotilla 记录、给 `adapter:"acp"` 记录加 `execute.replacedBy:"flotilla"`）与 `agent-runner/flotilla/flotilla-manifest.json`。
- 不改测试会必红：`lib/harness-catalog.test.js` 里 adapter 白名单是硬编码 `["dsh","acp","cursor-agent","cli"]`，新增 `flotilla` 会被拒 → 改为引用新导出的 `EXECUTE_ADAPTERS`，并补一条 flotilla facet 断言。
- 新增九个测试文件 `agent-runner/test/flotilla-*.test.mjs`（`node --test` 直跑，落在 unit-shard 扫描目录）：manifest / store / store-pg / lease / lease-events / adapter / turn / acp-lane / upgrade-check。
- 本轮（2026-12-10 尾巴回合）新增非测试文件：`agent-runner/flotilla/lease-events.mjs`（3.4 事件桥）、`scripts/acpx-upgrade-check.mjs`（8.2 门脚本）、`docs/flotilla-session-layer.md`（8.3 文档）；`package.json` 增 `dependencies.acpx = "0.23.0"`（1.2 声明半）与 `scripts.acpx:upgrade-check`（8.2 入口）。
- 2.1 的列名收敛为 `acpx_record_id`（acpx record 标识）+ `record_json`（完整记录），不是任务文字里的单列 `acpx_record_json`：会话记录要整体读回（偏好集、event log 指针），单列 JSON 会被迫在 SQL 里切字段。
- 6.1 的"回合执行走 `FlotillaAcpxAdapter.sendPrompt`"按设计第 4 步的并行窗口落地为：回合仍由 `acp.js` 的 flotilla 车道执行（它是既有 ACP 客户端），`sendPrompt` 是直调边界（真机枪脚本与后续直调方用它）。**没有引入第二个 ACP 客户端**，否则同一 task 会出现两个 queue owner。
- 7.1 的"单条 flotilla"以**可回滚迁移**实现：catalog 新增单条 `flotilla`（`adapter:"flotilla"` / `layout:"instructions-file"` / `names:["flotilla"]` / `acpxVersion:"0.23.0"` / 11 个 profiles），legacy ACP 记录保留并标 `replacedBy:"flotilla"` 供 9.1 回滚车道使用；硬删除留给 9.3 之后。
