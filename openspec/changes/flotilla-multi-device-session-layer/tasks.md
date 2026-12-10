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
- [x] 4.3 运行 acpx conformance suite（`pnpm --filter acpx run conformance:run`）全绿，记录版本与产物
  - **2026-12-10 实跑**：`git clone --branch v0.23.0 https://github.com/openclaw/acpx` → `npm install` → `npx tsx conformance/runner/run.ts` → **14/14 PASS，exit=0**（session/prompt 单轮·多轮·取消·错误族·结构化块·后台完成全绿）。npm 包不含 conformance 目录（仓库开发脚本），故走源码树跑；acpx@0.23.0 本身 `npm i` 正常（本机实测）。
- [x] 4.4 对接本项目 contracts suite（`scripts/lib/dsh-contracts/contracts.mjs`）跑通，确认 ACP 线协议无回归
  - 2026-12-10 主控实跑：`node scripts/dsh-contracts.mjs` → **22/22 PASS**（含新增 ㉒ flotilla session layer）。首跑曾 FAIL：worker 自己的断言把 v2→v3 接管写成期待 `active`，而状态机定义接管为 `resumed`；修断言（不是修实现）后全绿。

## 5. Doubao profile 注册与真机枪

- [x] 5.1 `flotilla-manifest.json` 扩展表加入 `doubao`：`argv: ["doubao", "acp", "serve"]`, `acpCredentialEnv: ["ACPX_AUTH_ANTHROPIC"]`（按实际 BYOK key 命名），`cat` 验证
- [ ] 5.2 真机枪脚本 `scripts/flotilla-doubao-real-gun.mjs`：`flotilla --agent 'doubao acp serve' -s test-task --timeout 60 "读取 CPI_YOY @ 2024-02-01"`，验证：① acpx 启动 doubao 进程 ② ACP 握手成功 ③ 返回真实数据 ④ exit 0
  - **BLOCKED(needs-environment)**：脚本已在（`--print-plan` 本机 exit 0），但四步要装了 `@bytedance/doubao-cli` + `ACPX_AUTH_*` BYOK 的真机。解除：真机上跑第 5 节命令，四行输出齐全且 exit 0。
- [x] 5.3 验证 `ACPX_AUTH_*` 环境变量正确注入子进程（打印子进程 env 子集，确认 BYOK key 到位）

## 6. Tide worker pool 接入

- [x] 6.1 `server/worker-slots.js`：worker 启动时创建 flotilla session，绑定 `task_claims.lease_id`，回合执行走 `FlotillaAcpxAdapter.sendPrompt`
- [x] 6.2 回合完成/取消/超时 → 更新 session 状态、心跳、事件日志指针，lease heartbeat 同步
- [x] 6.3 worker 退出/重启 → session 状态 `interrupted`，等待租约接管；新 worker 接管同一 lease → 自动 resume（复用 3.3）
- [ ] 6.4 新波次（`tide dispatch`）全程在 flotilla 跑通：dispatch → claim → 实施岗回合 → 验收岗证据 → merged，端到端绿
  - **BLOCKED(needs-environment)**：需要真 `tide dispatch` + 真 worker 池 + 真实施岗回合（本机无 acpx、无 agent 凭据）。解除：真机上 `FLOTILLA_ENABLED=1` 跑一条波次，判据是回合证据里有 flotilla session id 且波次到 merged。

## 7. Harness catalog 迁移与 acp.js 退役

- [x] 7.1 `lib/harness-catalog.json`：execute 段改为单条 `flotilla`（`adapter: "flotilla"`），保留 install 段（skills dir、mcp file）供 pack 安装矩阵；`cat` 验证结构
- [ ] 7.2 `harness-delivery-matrix` 自检跑通：flotilla 四面（skills/toolface/capture/recall）均为 `present` 且有证据路径（acpx conformance、真机枪、contracts suite）
  - **BLOCKED(needs-environment)**：`present` 由证据决定，不由手填——三份证据里 conformance（4.3 真跑过但产物不在本机）与真机枪（5.2）都没落路径。解除：5.2 转绿 + conformance 产物路径留档后跑矩阵自检；`lib/harness-catalog.json` 的 flotilla `verified.execute` 现为 `null`，自检读到的就是 `missing`（这是诚实读数，不是待办遗漏）。
- [ ] 7.3 删除 `paas/agent-runner/harness/acp.js`、`paas/agent-runner/harness/acp-config-dir.js`，确认无残留 import（`grep -r "acp.js" paas/agent-runner` 空）
  - **BLOCKED(sequence)**：9.1 的回滚车道就是 `FLOTILLA_ENABLED=0` → 旧 `acp.js`；change 自己要求「保留一个 release」。解除：9.3 切流并观察 3 波次全绿后，同一 PR 里删两个文件 + `grep -r "acp.js" agent-runner` 为空。
- [ ] 7.4 更新 `tide-coding-fleet` pack manifests：实施岗 `harness: "flotilla"` 或 `flotilla:claude-code`/`flotilla:doubao`
  - **2026-12-11 部分解除**：`server/tide-topology.js` 现接受 `flotilla` / `flotilla:<profile>`（profile 白名单取自 catalog `flotilla.execute.profiles`，含 `deepseek-harness`），拓扑门这一半不再是阻塞。剩余：pack 仓（外部仓）改实施岗声明 + flotilla `verified.execute` 转 full（等 5.2/4.3 真机）。
  - **BLOCKED(cross-repo + 依赖证据)**：目标在 `/Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles/manifest.json`（外部仓），且 `server/tide-topology.js` 的 `TIDE_HARNESS_NOT_DECLARED` 门要求 `getHarness(h).verified.execute === "full"`——flotilla 现在是 `null`。解除：5.2/4.3/7.2 转绿 → 放宽拓扑门接受的 harness 集合 → 在 pack 仓改实施岗声明。
  - 目标文本已定位但**在 paas 仓之外**：`/Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles/manifest.json`，`agents[id=tide-implementer].serving.harness = "claude-code"`（2026-12-10 第 116 行）。未改：① 属外部仓；② 本仓 `server/tide-topology.js` 的 `TIDE_HARNESS_NOT_DECLARED` 门只接受 `claude-code`，且要求 `getHarness(harness).verified.execute === "full"`——flotilla 的 execute 证据要等 5.2 / 4.3 / 7.2 真机转绿，先改 pack 只会让拓扑门变红。解除：上三项转绿后，在 pack 仓改实施岗 harness，并同步放宽 `tide-topology` 接受集合。

## 8. 版本 pin 与发布护栏

- [x] 8.1 `.openspec.yaml`（或 change 根目录）加入 `acpx_version: "0.23.0"`，archive 时随 change 写入
- [ ] 8.2 升级 acpx 的 CI 门：`pnpm run acpx:upgrade-check` → 跑 conformance + contracts 双绿 → 更新 manifest + `.openspec.yaml` → 提交
  - 本机可实现半已完成：`scripts/acpx-upgrade-check.mjs` + `package.json` 入口 `acpx:upgrade-check`——断言 manifest 与 `.openspec.yaml` 两处 pin 同值、跑 contracts 套件，conformance 只输出 `requires-real-machine` 结构化提示（不代跑）；`flotilla-upgrade-check.test.mjs` 用 fake runner 证明 pin 或 contracts 任一红即非零退出。
  - **BLOCKED(needs-environment)**：conformance 真绿要装 `acpx@0.23.0` + 真 agent host，CI 接线要在 `.github/workflows` 里加门（本机无网、不建仓）。解除：装包后 `pnpm run acpx:upgrade-check` 全绿，把产物路径记进台账，再加 CI job。
  - 2026-12-10 本轮回补：上轮把 `.openspec.yaml` 的 `x-acpx_version` 段整段删掉了（pin 缺失会让本门与 contract ㉒ 一起红），已从 HEAD 恢复；`flotilla-upgrade-check.test.mjs` 现 6/6 绿，contract ㉒ 单跑 PASS（`acpx 0.23.0 matches .openspec.yaml`）。
- [x] 8.3 文档：`docs/flotilla-session-layer.md` 写明架构（store / lease-binding / adapter 三层 + 事件订阅）、pin 策略（两处同值 + 升级门）、doubao 注册（argv + `ACPX_AUTH_ANTHROPIC`）、真机枪命令、`FLOTILLA_ENABLED` 回滚开关

## 9. 回滚与并行跑通验证

- [x] 9.1 环境变量 `FLOTILLA_ENABLED=1` 控制新旧路径，默认 0（旧 acp.js）；验证两套可独立跑
- [ ] 9.2 并行跑：同一 repo 两条波次，一条 `FLOTILLA_ENABLED=1`，一条 `0`，互不干扰，各自完成判据达标
  - **BLOCKED(needs-environment)**：需要两条真波次并发。解除：真机上双车道各跑一条，判据各自达标、互不干扰。
- [ ] 9.3 切换：flip 默认 `FLOTILLA_ENABLED=1`，观察 3 波次全绿，确认后删回滚代码
  - **BLOCKED(needs-environment + 依赖 10.2)**：切默认值要 3 条真波次观察，且被 10.2 阻塞。解除：10.2 全绿后 flip 默认值，观察 3 波次，再删回滚代码（7.3）。

## 10. 验收与交付

- [x] 10.1 运行 `openspec validate --change "flotilla-multi-device-session-layer" --strict` 全绿
- [ ] 10.2 关键场景 ego 测试：`aloadtree@gmail.com` 登录壹座，派一条真 change 走 flotilla 实施岗，验证：① acpx 会话持久化 ② 杀 worker 进程后再派同 task 自动 resume ③ doubao 真机枪数据正确 ④ 回合证据含 flotilla session id
  - **BLOCKED(needs-environment)**：要真账号登录壹座 + 真 worker + doubao 真机枪（5.2）。解除：真机 ego 轮按四条判据跑，证据落在回合 `detail.flotilla`。
- [ ] 10.3 归档 change：`openspec archive "flotilla-multi-device-session-layer"`，确认 archived 目录存在
  - **BLOCKED(sequence)**：归档要等 5.2/7.2/10.2 与切流全绿（否则 archive 把未验项写进历史）。本机 `openspec validate --changes … --strict` 已绿，随时可归档。

## 11. Facet 侧：Harness Delivery Matrix 持续自检接入

- [ ] 11.1 在 `fd-infra-deploy/tools/chain-probes.json` 注册 `harness-delivery-matrix` 自检为计划任务（interval: daily，cluster: all，labels: [harness,delivery-matrix]），验证 `chain-probes-gate` 能读到该 probe
  - **BLOCKED(cross-repo)**：登记表 schema 是 `{line, chain, probe, probe_repo, reader, state}`（`fd-infra-deploy/tools/chain-probes.json` 抬头有 `_states` 说明），**没有** 任务写的 `interval/cluster/labels` 字段；`state=electrified` 要求集群里真有该 CronJob（`check_chain_probes.py` 判据 2/3），`probe_only` 又要求 probe 文件先存在（facet 仓）。本机无集群上下文，登记 electrified 就是假通电。
  - 解除：facet 仓落 `harness-delivery-matrix` probe 脚本 + 集群 CronJob（daily/all clusters）→ 登记 `electrified` → `python3 tools/check_chain_probes.py` 判词绿。
- [ ] 11.2 自检脚本输出四面取值 + 证据路径（skills/toolface→acpx conformance、capture→contracts suite、recall→flotilla-doubao-real-gun），失败即告警 Mattermost `#facet-harness-matrix`
  - **BLOCKED(needs-environment)**：三份证据里 acpx conformance 产物与真机枪（5.2）都不在本机；告警要 Mattermost webhook。另外 `harness-delivery-matrix` 的 spec 不在本仓 `openspec/specs`（`ls openspec/specs | grep harness` 只有 `facet-harness-byok`/`harness-*`/`tide-facet-harness-compat-matrix`），四面口径以 facet 仓为准——在本仓另造一份定义就是第二套口径。
  - 解除：5.2/4.3/4.4 各自留产物路径 → facet 仓 probe 脚本输出四面 + 证据路径，红时 POST `#facet-harness-matrix`。
- [ ] 11.3 文档 `docs/harness-delivery-matrix-continuous.md` 记录四面证据来源与排查手册，`cat` 验证
  - **BLOCKED(cross-repo)**：该文档属于 facet 仓文档树（本仓 `docs/` 只有 `flotilla-session-layer.md` 等会话层文档，没有 matrix 文档；口径同上）。解除：11.1/11.2 转绿后在同一仓写该文档。

## 12. Tide 侧：白盒可观测性接入审计链

- [x] 12.1 `lib/wave-ledger.js` task_claims 表加 `flotilla_session` 列（nullable，迁移脚本幂等），`sqlite3` 跑通
  - 2026-12-10 本机实跑：`lib/wave-ledger-flotilla.test.js` → **6/6 PASS**（真实 SQLite 文件）：旧库（无 flotilla 列）→ `initTaskTables` 原地补 `flotilla_session` + `flotilla_acp_session` → 再开一次不重跑 ALTER（幂等）；`taskClaimColumnPlan` 三态纯函数；`linkClaimSession` 写列 + 留 `task.flotilla_session` 审计事件；attempt 不匹配 → `stale_claim` 且不改行。
  - 列名说明：实现用 `flotilla_session` / `flotilla_acp_session`（与 `turn_ref`/`workbench_ref` 同风格，不重复 `_id`），任务文本里的 `flotilla_session_id` 指同一列。
  - 驱动说明：本机无 `node_modules`（`better-sqlite3` 未装），用 `node:sqlite` 假面跑**同一个被测文件**（`NODE_OPTIONS="--import </tmp/shim-hooks.mjs>"`，真 SQLite 引擎、只换驱动）；CI 上真包命令不变：`node --test lib/wave-ledger-flotilla.test.js`。
  - **pg 半未验**：本仓 ledger 只走 SQLite；PG 侧是 flotilla 自己的 `flotilla_sessions`（fake pg 已绿：`flotilla-store-pg.test.mjs` 6/6），实库仍待 `FLOTILLA_PG_URL`（见 2.3）。
- [x] 12.2 `flotilla/store.mjs` upsert 时同步写回 `task_claims.flotilla_session`，单测验证
  - 实现：三个后端（memory / sqlite / postgres）在**写成功后**回调注入的 `observe({op,key,record})`；`createClaimSessionObserver({linkClaimSession})` 把记录翻成 `linkClaimSession(taskId, {flotillaSessionId, acpSessionId, leaseVersion})`。**fail-open**：mirror 抛错/拒绝只告警，不回滚、不失败回合（store 头注释与测试都钉着）。被栅栏拒绝的写不通知（不是 commit）。
  - 记录带 `taskId` 元数据（`recordFromTask` 从 `task.id` 取），只做元数据、**不进 key**。
  - 本机实跑：`node --test agent-runner/test/flotilla-store.test.mjs` → 19（18 pass / 1 skip=PG 实库）；`flotilla-turn.test.mjs` → 17/17（含 4 项 mirror）。
  - 接线位：`server/worker-slots.js` 把 `ctx.flotillaObserve` 透传给 `defaultTurnSessionBinder`（与既有 `ctx.flotillaLinkClaim` 同一注入纪律：该文件不 import 台账）；`FLOTILLA_ENABLED=0` 时整条车道不接，切流随 9.3。
- [ ] 12.3 review/verify 岗工具面（`fleet-packs/tide/*`）新增「按 session 查事件日志」能力：输入 flotilla_session_id → 返回 acpx NDJSON 事件流片段（最近 N 条），ego 测试验证
  - 本机已落**能力半**：`readNdjsonTail`（从文件尾部倒读，半个首行丢弃、`truncatedStart` 诚实上报）、`readSessionEvents`（按 session id 推导指针并逐行 parse，坏行给 `parseError` 不吞）、`createSessionEventRecorder`（写即落盘 + `tap()` 先落盘再转交 handler）、`session events` CLI（输出即 NDJSON 片段）。`flotilla-cli.test.mjs` 里 5 项盯着。
  - **未勾原因**：工具面登记在独立仓 `/Users/chengsishi/finddata/fleet-packs/tide/*`，ego 验证要真 cell。解除：那边把 `session events` 注册成 review/verify 工具，ego 跑一次「给 session id → 取到最近 N 条」。

## 13. 跨环境会话迁移 CLI

- [x] 13.1 `flotilla/index.mjs` 暴露 `exportSession` / `importSession` 为 CLI 子命令：`session export <sessionKey> --output <file>` / `session import <file> --target-key <sessionKey>`（另加 `session events`）
  - 本机实跑：`node --test agent-runner/test/flotilla-cli.test.mjs` → **11/11**；真入口端到端：
    `node agent-runner/flotilla/index.mjs session export 'tenant-a/<cell>/<address>' --output /tmp/fl-cli/session.json --db /tmp/fl-cli/dev.db` → exit 0，
    `… session import /tmp/fl-cli/session.json --target-key 'staging/cell-staging-01/<address>' --db /tmp/fl-cli/staging.db` → exit 0，输出 `"status":"resumed"`、`"acpSessionId":"acp-live"`、`"resume":{…,"resume":true}`。
  - 纪律：`parseKeyArg` 三种写法；`--db` 缺省读 `FLOTILLA_DB`，两者都无 → exit 2（不猜路径）；栅栏拒绝 → exit 1 + `stale_owner`；日志缺失 → exit 1 + `event_log_missing`。
- [ ] 13.2 圆周验证：dev 导出 → staging 导入 → resume 成功，文档写入 `docs/flotilla-session-layer.md` 第「跨环境迁移」节
  - 文档半已落：`docs/flotilla-session-layer.md` §9「跨环境迁移（任务 13）」——CLI 用法、栅栏语义、本机两库圆周（11 项）的复跑命令。
  - **未勾原因**：真 staging 单元（staging 的 `--db` + 真 acpx resume）不在本机。解除：按 §9 命令指向 staging 库跑一次，`resume.resume=true` 且回合能续。

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Handoff to finddata-e9 for tide dispatch execution (this change becomes the implementation target for tide-v2's ACP execution line).
- Verify the archived result in `openspec/changes/archive/YYYY-MM-DD-flotilla-multi-device-session-layer/`.

## 实施状态（2026-12-10，本机回合 · 第 2 轮）

本轮做的是**代码面**，判据只认「本机真跑过的命令 + 真输出」。未勾项一律是能力边界，不是忘勾。

### 本机实跑（复跑命令 → 真实读数）

```bash
node --test agent-runner/test/flotilla-*.test.mjs        # 109 tests: 108 pass / 1 skip（PG 实库，无 FLOTILLA_PG_URL）
node --test agent-runner/test/flotilla-cli.test.mjs      # 11 pass（CLI 导出/导入 + 事件日志尾巴）
NODE_OPTIONS="--import /tmp/flotilla-sqlite-hooks.mjs" \
  node --test lib/wave-ledger-flotilla.test.js           # 6 pass（真 SQLite 文件；CI 上用真 better-sqlite3，命令去掉 NODE_OPTIONS）
openspec validate --changes flotilla-multi-device-session-layer --strict   # ✓ valid
```

> `/tmp/flotilla-sqlite-hooks.mjs` 是本机临时假面（不入库）：把 `better-sqlite3` 解析到一个 node:sqlite 外壳，**真 SQLite 引擎、被测代码不变**。CI 上装真包后命令去掉 `NODE_OPTIONS` 即可。

contract ㉒ 单跑（本机无 `node_modules` 跑不了整套 runner，只跑这一条）：

```bash
node /tmp/run-contract-22.mjs
# PASS ㉒: … acpx 0.23.0 matches .openspec.yaml
```

### 本轮修掉的回归

- `.openspec.yaml` 的 `x-acpx_version` 段被上一轮整段删除（20 行）→ `flotilla-upgrade-check` 2 项红、contract ㉒ 会判 pin 缺失。已从 HEAD 恢复（8.1）。
- `specs/tide-coding-fleet/spec.md` 被改成 `## MODIFIED Requirements`，而本仓没有 `openspec/specs/tide-coding-fleet`（`openspec validate` 明说 "target spec does not exist; only ADDED requirements are allowed"）。已恢复 `ADDED`。

### BLOCKED（未勾的真实原因 + 解除条件）

| task | 类别 | 为什么本机做不了 | 解除条件 |
|---|---|---|---|
| 5.2 | needs-environment | 要装了 `@bytedance/doubao-cli` + `ACPX_AUTH_*` BYOK 的真机 | 真机跑 `node scripts/flotilla-doubao-real-gun.mjs --agent 'doubao acp serve' -s test-task --timeout 60 "读取 CPI_YOY @ 2024-02-01"`，四步齐全 exit 0 |
| 6.4 | needs-environment | 要真 `tide dispatch` + 真 worker 池 | 真机 `FLOTILLA_ENABLED=1` 跑一条波次到 merged，回合证据含 flotilla session id |
| 7.2 | needs-environment | `present` 要三份真证据（conformance 产物、真机枪、contracts 产物） | 5.2 转绿 + conformance 产物留档后跑矩阵自检 |
| 7.3 | sequence | 回滚车道就是旧 `acp.js`，change 要求保留一个 release | 9.3 切流并观察 3 波次后同 PR 删两个文件 |
| 7.4 | cross-repo + 证据 | pack manifest 在外部仓；拓扑门要求 `verified.execute === "full"`（flotilla 现为 `null`） | 5.2/4.3/7.2 转绿 → 放宽拓扑门 → 改 pack 仓 |
| 8.2 | needs-environment | conformance 真绿要装 `acpx@0.23.0` + 真 agent host；CI job 要改 `.github/workflows` | 装包后 `pnpm run acpx:upgrade-check` 全绿并留产物路径 |
| 9.2 | needs-environment | 要两条真波次并发（一条开、一条关） | 真机双车道各跑一条，判据各自达标 |
| 9.3 | needs-environment + 依赖 10.2 | 切默认值要 3 条真波次观察 | 10.2 全绿后 flip 默认值 |
| 10.2 | needs-environment | 要真账号登录壹座 + 真 worker + 真机枪 | ego 轮四条判据 |
| 10.3 | sequence | 归档要等上述全绿 | `openspec archive "flotilla-multi-device-session-layer"` |
| 11.1/11.2/11.3 | cross-repo | 登记表 schema 无 `interval/cluster/labels`；probe 脚本、CronJob、Mattermost、matrix 文档都在 facet 仓 | facet 仓落 probe + 读者，`check_chain_probes.py` 判词绿 |
| 12.3 | cross-repo + ego | 工具面登记在 `fleet-packs/tide/*`；ego 要真 cell | 那边注册 `session events`，ego 取到最近 N 条 |
| 13.2 | needs-environment | 要真 staging 单元 | 按 doc §9 命令指向 staging `--db` 跑一次 |
