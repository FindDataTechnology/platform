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
  - **2026-12-11 BLOCKED（needs-environment）**：脚本已在（`--print-plan` 安全模式可跑，本机无进程无网络），但四步验证要求真进程 + 真 key。本机缺 `@bytedance/doubao-cli`、缺 `acpx@0.23.0` 安装（无网络）、缺 `ACPX_AUTH_ANTHROPIC` BYOK。**不假勾、不写「已验证」。**
  - 解除条件：装了 doubao CLI 且持有 BYOK key 的机器跑第 5 节命令，四步各自打一行且 exit 0；产物回填 `evidence/flotilla-doubao-real-gun.json`（`profiles:["doubao"]`）供 7.2/7.8 消费。
- [x] 5.3 验证 `ACPX_AUTH_*` 环境变量正确注入子进程（打印子进程 env 子集，确认 BYOK key 到位）

## 6. Tide worker pool 接入

- [x] 6.1 `server/worker-slots.js`：worker 启动时创建 flotilla session，绑定 `task_claims.lease_id`，回合执行走 `FlotillaAcpxAdapter.sendPrompt`
- [x] 6.2 回合完成/取消/超时 → 更新 session 状态、心跳、事件日志指针，lease heartbeat 同步
- [x] 6.3 worker 退出/重启 → session 状态 `interrupted`，等待租约接管；新 worker 接管同一 lease → 自动 resume（复用 3.3）
- [ ] 6.4 新波次（`tide dispatch`）全程在 flotilla 跑通：dispatch → claim → 实施岗回合 → 验收岗证据 → merged，端到端绿

## 7. Harness catalog 迁移与 acp.js 退役

- [x] 7.1 `lib/harness-catalog.json`：execute 段改为单条 `flotilla`（`adapter: "flotilla"`），保留 install 段（skills dir、mcp file）供 pack 安装矩阵；`cat` 验证结构
- [ ] 7.2 `harness-delivery-matrix` 自检跑通：flotilla 四面（skills/toolface/capture/recall）均为 `present` 且有证据路径（acpx conformance、真机枪、contracts suite）
  - **2026-12-11 BLOCKED（needs-environment）**：自检脚本本身已落（11.2），本机跑出四面全 `missing` / `EXIT=1`——因为本机无 `node_modules`、无 acpx、无真 agent host，三份 artifact 一份都产不出。脚本不会为了好看把这四面刷绿（`evaluateSource` 只认 artifact 的 `ok`+`at`+`profiles`）。
  - 解除条件：有网机器 `pnpm add -w acpx@0.23.0` → `pnpm --filter acpx run conformance:run` 写 `evidence/acpx-conformance.json`；装上依赖 `node scripts/dsh-contracts.mjs` 写 `evidence/dsh-contracts.json`；真机跑 5.2 写 `evidence/flotilla-doubao-real-gun.json`。三份齐且 `at` 在 36h 内 → `node scripts/lib/harness-delivery-matrix.mjs` 应 `EXIT=0`。
- [ ] 7.3 删除 `paas/agent-runner/harness/acp.js`、`paas/agent-runner/harness/acp-config-dir.js`，确认无残留 import（`grep -r "acp.js" paas/agent-runner` 空）
  - **2026-12-11 BLOCKED（本机核实，非环境门）**：验收前提为假——两个文件都有活消费者。`acp.js` **24 个文件有真实引用**，其中 **17 个在本轮文件白名单之外**：`test/acp-{usage-model,resume-mcp,stream-subtypes,thought-pulse,permission-toolpolicy}.test.mjs`、`test/facet-kernel-acp-contract.test.mjs:17`、`server/tide-dispatch.test.js:9`、`scripts/{test-acp-adapter,test-acp-permission,test-harness-adapter,verify-tide-convergence,verify-tide-real-runner,verify-session-supervisor,verify-facet-kernel-offline,tide-run-backlog}.mjs`、`facet/cli/acp-reliability.test.mjs:9-12`、`scripts/build-facet-tide.mjs:50`（发布打包 allowlist，删文件即留悬空条目）。`acp-config-dir.js` **6 个文件引用，5 个在白名单外**：`claude/settings.js:43`、`scripts/test-claude-settings.mjs:27`、`scripts/test-tool-face.mjs:31`、`scripts/test-acp-credential-channel.mjs:19`、`server/tide-topology.test.js:15`。白名单内的 7 处（`facet/cli/facet.js:43`、`server/tide-conductor-loop.js:178`、`scripts/lib/dsh-contracts/contracts.mjs:1818`、`packages/facet-kernel/src/session-contract.test.js:94`、`agent-runner/{acp-task-runner.test.js:10,test/flotilla-acp-lane.test.mjs:12,test/memory.test.mjs:17}`）改完仍不够，删文件即让 17+5 处 import 落地成 `ERR_MODULE_NOT_FOUND`。
  - 与 15.1 是同一事实：7.3 的真实面是「24+6 个消费者逐一定向（迁 FlotillaAcpxAdapter / 保留薄 ACP 直连 / `acp-config-dir` 的 tool-face 表本就与 ACP 协议无关，宜拆出而非删除）」，属方案分叉 + 越界，需调度岗裁决，不由实施岗拍板。
  - 复跑：`grep -rn "harness/acp\.js" --include=*.js --include=*.mjs . | grep -v node_modules` → 24 文件；基线绿：`node --test agent-runner/test/flotilla-acp-lane.test.mjs` → tests 6 / pass 6 / fail 0。
  - 解除：15.1 去向表定稿 + 白名单扩到上列 17+5 个文件（或拆出 `agent-runner/harness/tool-face.js` 承接 TOOL_FACE_RULES 后再删 `acp-config-dir.js`）。
- [ ] 7.4 更新 `tide-coding-fleet` pack manifests：实施岗 `harness: "flotilla"` 或 `flotilla:claude-code`/`flotilla:doubao`
  - **2026-12-11 BLOCKED（本机实测，非环境门）**：7.7 只放宽了「声明门」，execute 门仍诚实——`lib/harness-catalog.json` 的 flotilla 记录 `verified.execute = null`。把 pack 的 harness 改成任一 flotilla 形状后跑真校验：`claude-code` → `["TIDE_ROLE_MCP_TOOLS_WIDEN","TIDE_ROLE_MCP_TOOLS_REQUIRED"×3]`（脏树既有红）；`flotilla` / `flotilla:doubao` / `flotilla:claude-code` → 同上 **+ `TIDE_HARNESS_NOT_VERIFIED`**。复跑：`node --input-type=module -e 'import{validateTideTopology,readTidePackInputs}from"./server/tide-topology.js";…'`（改 roles.agents[tide-implementer].serving.harness 后对比）。
  - 另有两条硬钉：① `server/tide-topology.test.js:57-60` 断言真包实施岗 `serving` **恰为** `{protocol:"a2a",harness:"claude-code"}`，改包该 test 必红（该文件不在本轮白名单）；② 唯一声明点在外部仓 `fleet-packs/tide/tide-coding-roles/manifest.json:148`（`template.json` 与 `tide-coding-fleet/manifest.json` 均无 `harness` 字段，故 manifest 即真源），而该工作树正带着另一会话未提交改动（分支 `tide/pack-v2`，`git diff --stat` = 50+/9-），脏树已让 `node --test server/tide-topology.test.js` 基线就红（tests 16 / pass 14 / fail 2），在其中改 harness 既不可审也会把别人的在途改动一起带进暂存区。
  - 解除：5.2 真机枪 + 7.2 矩阵转绿 → 置 flotilla `verified.execute="full"`（附证据路径）→ 同一批改 `server/tide-topology.test.js:57-60` 与 pack `manifest.json:148`，且 fleet-packs 工作树先干净。
  - 2026-12-10 先记（行号与门形状已由上面两条实测修正）：目标文本在 paas 仓之外，当时未改；原文写的「第 116 行」实为 `manifest.json:148`，「`TIDE_HARNESS_NOT_DECLARED` 只接受 `claude-code`」的说法已被 7.7 取代——现在声明门接受 `flotilla[:profile]`，但 execute 门仍拒（`verified.execute=null`）。
- [x] 7.5（2026-12-11 已落：catalog 的 flotilla 记录 profiles 现为 claude-code/codex/cursor/deepseek-harness/doubao/gemini/hermes/kimi/opencode/pi/qoder/qwen 12 个；各 harness 记录保留 install 段；`deepseek-harness` 经 acpx 0.23.0 tarball 实证 argv=["dsh","--profile","acp"]）`lib/harness-catalog.json`：`claude-code` execute `adapter: "acp"` → `"flotilla"`；追加 `doubao`、`qwen`、`opencode`、`kimi`、`deepseek-harness`（dsh ACP）等，`adapter: "flotilla"`；install 段保留供 pack 安装矩阵。`cat` 验证结构。
- [x] 7.6（2026-12-11 已落：flotilla-manifest.json profiles 补 `deepseek-harness`（builtin: true, acpxProfile: deepseek-harness），与 catalog flotilla.execute.profiles 集合一致；flotilla-manifest.test 全绿）`flotilla-manifest.json` 扩展表与 catalog execute 段同步（单一事实源），profile 列表一致。
- [x] 7.7（2026-12-11 已落：tide-topology 接受 `claude-code` / `flotilla` / `flotilla:<profile>`；未知 profile 报 TIDE_HARNESS_NOT_DECLARED；execute 门保持诚实（verified.execute=null 时仍报 TIDE_HARNESS_NOT_VERIFIED）；新增正反例测试，11/11 绿）`server/tide-topology.js`：接受所有 `flotilla:*` 前缀，验证 `verified.execute === "full"`；现有测试跑通。
- [ ] 7.8 `harness-delivery-matrix` 自检跑通：所有 flotilla profile（claude-code/doubao/qwen/opencode/kimi/deepseek-harness）四面（skills/toolface/capture/recall）均为 `present` 且有证据路径（acpx conformance + 真机枪 / contracts suite）。
  - **2026-12-11 BLOCKED（needs-environment）**：与 7.2 同一台机器的同一批 artifact；额外要求按 profile 计的证据——`acpx-conformance` 与 `flotilla-doubao-real-gun` 的 `covers` 都是 `per-profile`，artifact 的 `profiles` 数组必须点名该 profile（`resolveCell:237`），一次 doubao 真机枪不会让 `kimi` 的 recall 变绿。
  - 解除条件：catalog 的 `flotilla.execute.profiles` 12 个 profile 逐个有 conformance 记录（可一次 artifact 列多个 profile）+ recall 各跑一次；`--json` 里 `faceValues` 四面皆 `present` 且 `profiles.length === 12`。

## 8. 版本 pin 与发布护栏

- [x] 8.1 `.openspec.yaml`（或 change 根目录）加入 `acpx_version: "0.23.0"`，archive 时随 change 写入
- [x] 8.2 升级 acpx 的 CI 门：`pnpm run acpx:upgrade-check` → 跑 conformance + contracts 双绿 → 更新 manifest + `.openspec.yaml` → 提交
  - **2026-12-11 实施（门的第三条腿补齐；双文件记录同值）**
    - `scripts/acpx-upgrade-check.mjs:251`：新增 conformance leg——校验**记录**而不代跑：记录版本必须 == pin、result=pass、failed=0、exitCode=0、passed≥1、total=passed+failed、command 与 `acpx.conformanceCommand` 一致、`source` 非空；`.openspec.yaml` 的 `x-acpx_conformance_*` 与 manifest 记录逐字段对照（缺=红 `conformance_change_missing`，不一致=红 `conformance_change_mismatch`）。红即 **exit 4**；`run:false` 恒不变（本门从不声称跑过 conformance）。
    - `agent-runner/flotilla/manifest.mjs:261`：纯函数 `validateConformanceRecord(manifest,{changeRecord})`（conformance_missing / conformance_version_drift / conformance_red / conformance_record_invalid / conformance_change_mismatch 五类 code）；`agent-runner/flotilla/index.mjs` 导出。
    - `agent-runner/flotilla/flotilla-manifest.json:17`：`acpx.conformance` = {version 0.23.0, result pass, passed 14, failed 0, total 14, exitCode 0, ranAt 2026-12-10, command `pnpm --filter acpx run conformance:run`, actualCommand `npx tsx conformance/runner/run.ts（acpx v0.23.0 源码树；npm 包不含 conformance/）`, source `…/tasks.md#4.3`}。**转写自 4.3 的真跑记录，本门未代跑**。
    - `openspec/changes/flotilla-multi-device-session-layer/.openspec.yaml:31`：`x-acpx_conformance_{version,result,passed,failed,exit_code,ran_at,source}` 平铺键（x- 前缀，openspec 忽略；正则可读，不依赖 YAML parser——本机恰是无 node_modules 的机器）。
  - 复跑与真输出：
    - `node --test agent-runner/test/flotilla-upgrade-check.test.mjs` → **tests 13 / pass 13 / fail 0**（新增红例：记录缺失、版本漂移 0.22.0、failed>0、命令漂移、变更侧缺键、变更侧版本不一致；另含快照剪枝树绿例）
    - `node --test agent-runner/test/flotilla-manifest.test.mjs` → **tests 16 / pass 16 / fail 0**；`node --test agent-runner/test/flotilla-*.test.mjs` → **tests 143 / pass 142 / fail 0 / skipped 1**
    - `pnpm run acpx:upgrade-check` → `pin 0.23.0 | change 0.23.0 | match=true`；`conformance: recorded-pass — recorded 14/14 pass @ 2026-12-10 … (run=false)`；`contracts: red (exit 1)` → **exit 3**。红因 `ERR_MODULE_NOT_FOUND: @deepseek-ai/dsh-sdk-client`（本机无 node_modules/无网络，非代码回归；真实 contracts 22/22 见 4.4）。
    - 门的绿路实跑（contracts 腿用真子进程 fake 绿，只证明判定链）：`node scripts/acpx-upgrade-check.mjs --contracts-cmd "node -e 'process.exit(0)'"` → **exit 0**，`ok:true`、`conformance.status=recorded-pass`、`conformance.run=false`。
    - `openspec validate --changes "flotilla-multi-device-session-layer" --strict` → `✓ change/flotilla-multi-device-session-layer`（全仓 23 passed / 2 failed；两个红是别的 change 的既有问题：pack-face-references、pack-native-dashboards）。
  - CI 接线（本轮能接的）：`agent-runner/test/flotilla-upgrade-check.test.mjs` 在 unit lane 的 runnable 列表内（`node scripts/unit-shard.mjs --list-runnable | grep upgrade-check` 命中）→ CI unit shard 跑门的全部判据（真实 manifest/.openspec.yaml 三方同值；公开快照剪枝时按 carve-out 跳过变更侧）。`pnpm run acpx:upgrade-check` 作为 workflow step 需改 `.github/workflows/ci.yml`（不在本轮文件白名单）→ **未接，留给后续轮**。
  - 提交：本轮纪律「Do NOT git commit / 不要提交」→ 改动留在工作树由 tide gate 结算（文件：`scripts/acpx-upgrade-check.mjs`、`agent-runner/flotilla/{manifest.mjs,index.mjs,flotilla-manifest.json}`、`openspec/changes/flotilla-multi-device-session-layer/{.openspec.yaml,tasks.md}`、`agent-runner/test/{flotilla-upgrade-check,flotilla-manifest}.test.mjs`）。
- [x] 8.3 文档：`docs/flotilla-session-layer.md` 写明架构（store / lease-binding / adapter 三层 + 事件订阅）、pin 策略（两处同值 + 升级门）、doubao 注册（argv + `ACPX_AUTH_ANTHROPIC`）、真机枪命令、`FLOTILLA_ENABLED` 回滚开关

## 9. 回滚与并行跑通验证

- [x] 9.1 环境变量 `FLOTILLA_ENABLED=1` 控制新旧路径，默认 0（旧 acp.js）；验证两套可独立跑
- [ ] 9.2 并行跑：同一 repo 两条波次，一条 `FLOTILLA_ENABLED=1`，一条 `0`，互不干扰，各自完成判据达标
- [ ] 9.3 切换：flip 默认 `FLOTILLA_ENABLED=1`，观察 3 波次全绿，确认后删回滚代码

## 10. 验收与交付

- [x] 10.1 运行 `openspec validate --change "flotilla-multi-device-session-layer" --strict` 全绿
- [ ] 10.2 关键场景 ego 测试：`aloadtree@gmail.com` 登录壹座，派一条真 change 走 flotilla 实施岗，验证：① acpx 会话持久化 ② 杀 worker 进程后再派同 task 自动 resume ③ doubao 真机枪数据正确 ④ 回合证据含 flotilla session id
  - **2026-12-11 BLOCKED（needs-environment）**：需要真实账号登录的壹座实例 + 真 change 派单 + 能杀 worker 的进程控制。本机无登录态、无 acpx 安装、无 doubao key；④ 依赖 ①。**不假勾。**
  - 解除条件：ego 机 `aloadtree@gmail.com` 登录 → 派一条真 change 走 `flotilla:doubao` → 中途 `kill <worker pid>` 再派同 task，观察自动 resume → 回合证据里能读到 flotilla `sessionId` / `acpSessionId` / `eventLogPointer`（`flotillaEvidence()` 的四个字段）。
- [ ] 10.3 归档 change：`openspec archive "flotilla-multi-device-session-layer"`，确认 archived 目录存在

## 11. Facet 侧：Harness Delivery Matrix 持续自检接入

- [ ] 11.1 在 `fd-infra-deploy/tools/chain-probes.json` 注册 `harness-delivery-matrix` 自检为计划任务（interval: daily，cluster: all，labels: [harness,delivery-matrix]），验证 `chain-probes-gate` 能读到该 probe
  - **2026-12-11 BLOCKED（跨仓，非环境门）**：`chain-probes.json` 在 `fd-infra-deploy` 仓，本轮实施范围限定在 paas 工作树（`openspec/changes/` + 下列文件），改它属于跨仓改动，按纪律不动。**保持 `[ ]`**，不写「已验证」。
  - 解除条件：在 `fd-infra-deploy` 的工作树里加一条 `{ name: "harness-delivery-matrix", interval: "daily", cluster: "all", labels: ["harness","delivery-matrix"], command: "node scripts/lib/harness-delivery-matrix.mjs --json" }`，再跑 `chain-probes-gate` 确认能枚举到它。脚本侧入口已就绪（11.2），`--json` 是探针消费的机器可读面。
- [x] 11.2 自检脚本输出四面取值 + 证据路径（skills/toolface→acpx conformance、capture→contracts suite、recall→flotilla-doubao-real-gun），失败即告警 Mattermost `#facet-harness-matrix`
  - **2026-12-11 已落**：`scripts/lib/harness-delivery-matrix.mjs`（纯逻辑 + CLI，`isEntrypoint` 守门）
    - 四面与证据源的映射是写死的表，被测试钉住：`FACE_SOURCE:69`（skills/toolface→`acpx-conformance`、capture→`contracts-suite`、recall→`flotilla-doubao-real-gun`），源声明含产物路径/生产命令/覆盖粒度 `EVIDENCE_SOURCES:81`
    - 四面取值 + 证据路径即输出契约：`renderFaceLines:335` 打 `face=… value=… evidence=<绝对路径> source=… (present/stale/missing/…)/(profile 数)`；面值 `faceValue:271`（present/partial/stale/missing，**不取平均**）；逐 profile 网格 `renderProfileLines`；红时追加 `renderSourceLines` 的原因 + 复跑命令
    - 判定链：`normalizeArtifact:135`（kind/version/source/ok/at 逐项对，`per-profile` 源必须点名 profile）→ `evaluateSource:182`（missing/invalid/stale/ok 四态，打印它实际读的路径与「该跑哪条命令」）→ `resolveCell:237`（一次 doubao 真机枪不给 kimi 的 recall 背锅）→ `buildMatrix:296`
    - 告警：`MATTERMOST_CHANNEL:113` 写死 `#facet-harness-matrix`；`alertPayload:384` 正文含每个红面 + 证据路径 + 首条原因；`postAlert:411` 的投递结果照实（`delivered`/`no_webhook`/`http_error`/`network_error`），**没配 webhook 不谎称告警过**；`runMatrix:457` 绿不发、红恰好发一次
    - profile 列表从 `lib/harness-catalog.json` 的 `flotilla.execute.profiles` 读（`loadFlotillaProfiles:432`），缺失抛 `CATALOG_FLOTILLA_PROFILES_MISSING`，不猜默认
  - 红绿对照（本机，单文件）：`node --test scripts/lib/harness-delivery-matrix.test.mjs` → **tests 19 / pass 19 / fail 0**；变异验证（把 `FACE_SOURCE.capture` 改成 `"acpx-conformance"`）→ **pass 16 / fail 3**（四面映射、`kimi` 不冒领、stale 分面三处各红一条），改回 → 19/19 绿
  - 本机实跑：`node scripts/lib/harness-delivery-matrix.mjs --no-alert` → 四面 `value=missing`（12 profiles × 4 面，`present=0`），`evidence` 打印三个 artifact 绝对路径，`EXIT=1`。**这是诚实态**：本机无 `node_modules`/acpx/真 agent host，产不出任何 artifact；转绿属 7.2/7.8 的真机轮，不在本项。
  - **旧注记「CI 不跑 scripts/lib」已不成立（2026-12-12 核实）**：`scripts/unit-shard.mjs:126` 就有 `{ dir: "scripts/lib", test: …endsWith(".test.mjs") }`（基线 `cf8ea6a27` 同），`node scripts/unit-shard.mjs --list-runnable | grep scripts/lib` 同时点名 `harness-delivery-matrix.test.mjs` 与本轮新增的 `probe-flotilla-runtime.test.mjs`；`node --test scripts/test-unit-shard-coverage.mjs` → 8/8 绿。**结论：这两份单测在 CI unit 车道内**，不需要再开转发文件。
- [x] 11.3 文档 `docs/harness-delivery-matrix-continuous.md` 记录四面证据来源与排查手册，`cat` 验证
  - **2026-12-11 已落**：`docs/harness-delivery-matrix-continuous.md`（209 行）。九节：它答什么/不答什么（配置存在≠能力成立，`facet/cli/facet.js:4116`）→ 四面证据源表（含覆盖粒度 why）→ 取值语义（格级三态 + 面级四值，不取平均）→ artifact contract（`kind`/`version`/`source`/`ok`/`at`/`artifact`/`profiles`/`detail`）→ 怎么跑（含 `--print-runbook`、退出码 0/1/2）→ 告警（八个 `code` 语义，含 `no_webhook` 不谎报）→ 当前状态（本机 RED 原文 + 三处缺口与解除条件 + 11.1 跨仓未做）→ 排查手册 8 条（按 `reason` 现象分派）→ 与 `acpx:upgrade-check` / `generate-harness-matrix-doc.mjs` 的关系（**不是**同一个矩阵）
  - 复跑：`cat docs/harness-delivery-matrix-continuous.md`（已执行，209 行，表格与代码块完整）

## 12. Tide 侧：白盒可观测性接入审计链

- [x] 12.1 `lib/wave-ledger.js` task_claims 表加 `flotilla_session` 列（nullable，迁移脚本幂等），`sqlite3` 跑通
- [x] 12.2 `flotilla/store.mjs` upsert 时同步写回 `task_claims.flotilla_session`，单测验证
- [ ] 12.3 review/verify 岗工具面（`fleet-packs/tide/*`）新增「按 session 查事件日志」能力：输入 flotilla_session_id → 返回 acpx NDJSON 事件流片段（最近 N 条），ego 测试验证
  - **2026-12-12 状态：能力面已落，工具面 BLOCKED（跨仓 + 需 ego）**
    - 能力：`agent-runner/flotilla/index.mjs:523` `readSessionEvents(sessionId, {limit,pointer,root,dir})`（最近 N 条、带 pointer、`truncatedStart`，`no_session_id`/`no_log` 结构化区分）；CLI `session events` 已在 13.1 落。
    - 缺口：`fleet-packs/tide/*` 不在本工作树（`ls fleet-packs` 无此目录），工具面 manifest 加不进本簇；ego 测试需环境轮。
  - 解除条件：fleet-packs lane 在 review/verify 岗工具面挂 `readSessionEvents`（flotilla_session_id → 最近 N 条 NDJSON），ego 跑通后勾。

## 13. 跨环境会话迁移 CLI

- [x] 13.1 `flotilla/index.mjs` 暴露 `exportSession` / `importSession` 为 CLI 子命令：`session export <sessionKey> --output <file>` / `session import <file> --target-key <sessionKey>`（另加 `session events`）
- [ ] 13.2 圆周验证：dev 导出 → staging 导入 → resume 成功，文档写入 `docs/flotilla-session-layer.md` 第「跨环境迁移」节

## 14. 实施审计后补漏（子代理调研发现）

- [ ] 14.1 **Flotilla adapter 独占 journal**：`FlotillaAcpxAdapter` 当前有自己的内存 `#sessions` Map，从不碰 store。持久化 `acpSessionId` 在 `acp.js` journal lane 和 `adapter.mjs` 两处实现。改为 adapter 从 store 读写 `acpSessionId`，`acp.js` 的 journal lane 成为死代码后随 7.3 删除。验收：`grep -c "acpxRecord\|acpSessionId" acp.js` = 0。
  - **2026-12-12 状态：adapter 半已落，删除半 BLOCKED（依赖 7.3/15.1 裁决）**
    - adapter 侧已实现并被测试钉住：`agent-runner/flotilla/adapter.mjs:108` 的 `#sessions` 只存 runtime-local id；`getSession()`（`:229`）经注入 journal 读回 `acpSessionId/recordId/profile/cwd`；`createSession()` 写 journal（`:204-214`）。`node --test agent-runner/test/flotilla-adapter.test.mjs` → **14/14 pass**。
    - 验收 `grep -c ... acp.js` = 0 **未达成、且不能在本轮达成**：`agent-runner/harness/acp.js` 现有 **19** 处 `acpSessionId/acpxRecord`；其 journal lane 仍服务活着的 legacy 车道（facet chat `--resume`、ACP 直连消费者），删它先要 15.1 的消费者去向表 + 7.3 的删除批次，属调度岗裁决，不由实施岗拍板。
    - 复跑：`grep -c "acpxRecord\|acpSessionId" agent-runner/harness/acp.js` → `19`；`node --test agent-runner/test/flotilla-adapter.test.mjs` → 14 pass。
  - 解除条件：7.3/15.1 定稿「acp.js 保留薄直连或迁移」后，在删除 `acp.js` 的同一批把 journal lane 一并移除；届时 grep 才允许为 0。
- [x] 14.2（2026-12-11 声明门已落：registry 注册 `kind: "flotilla"`（含 `flotilla:<profile>` 拼写）；hostabilityVerdict 接受 flotilla 无需 ACP argv、profile 按 catalog 白名单校验；未注入 factory 时 create() 结构化拒绝（UNSUPPORTED_HARNESS，不静默回落 ACP 道）；tide-topology 侧见 7.7；契约钉在 scripts/test-harness-registry-flotilla.mjs 3/3。**manager.js 的 FlotillaAcpxAdapter 构建路径未接**——FlotillaAcpxAdapter 接口是 createSession/sendPrompt，与 manager 消费的 start/turn/stop 不同形，需真机验证再桥接，勿臆造 wrapper。真机验收（pod 起 flotilla:doubao）仍待环境轮）**Runner hosting for `flotilla`**：registry 加 `kind: "flotilla"` 条目；`manager.js` 的 spawn 路径构建 `FlotillaAcpxAdapter` 并传 `spawnSpec.flotilla = {tenantId, cellId, taskAddress}`；`hostabilityVerdict` 接受 flotilla 无需 ACP argv；`tide-topology.js` 接受 `flotilla` / `flotilla:<profile>` 前缀。验收：`flotilla:doubao` 部署到 pod 真能起。
- [x] 14.3 **生产 profile 解析**：`descriptor.harness = "flotilla:doubao"` → `spec.profile = "doubao"` 解析链接通（当前 `canonicalHarnessId` 返回 null，`flotillaTarget()` 只在测试里用）。验收：`agent-serving.js` 产出的 descriptor 能被 manager 正确路由。
  - **2026-12-12 完成（routing/解析链）；真回合桥留 15.4**
    - 根因：`names().includes("flotilla:doubao")` 恒 false → manager preflight 把 profile-qualified descriptor 判成 `UNSUPPORTED_HARNESS`，profile 也到不了 factory。
    - `agent-runner/harness/registry.js:149` 新增 `hosts(name)`（profile-qualified 名走 `parseFlotillaTarget` + `hostabilityVerdict`，未知 profile 仍拒）；`:249` 新增 `harnessRoute()`，preflight 与 spawn 同读一处，`flotilla:doubao` 解析后保留后缀、`kind="flotilla"`；`create()` 的 entry 查找对 profile-qualified 名回落到 `flotilla` entry，factory 实收 `profile="doubao"`。
    - `agent-runner/manager.js:736`（acquire preflight）与 `:1951`（#spawnChild）改用 `harnessRoute`；`:1964` 对 flotilla kind 在任何 dsh home 物化**之前**结构化拒绝（消息点名 15.4），不静默回落；respawn 循环对 `UNSUPPORTED_HARNESS` 直接上抛（永久错误不烧冷启预算，`:781`）。
    - 验证：`node --test agent-runner/test/flotilla-manager-route.test.mjs` → **3/3 pass**（真 `ChildManager.acquire`：`flotilla:doubao` 被 flotilla 道接住并在 bridge 处**一次**拒绝，无 2/4/8s 重试；负例 `flotilla:nope` 仍在 preflight 判 unknown；生产 allowlist 下 `flotilla:claude-code` 不走 ACP 道）；`node --test scripts/test-harness-registry-flotilla.mjs` → **8/8 pass**（含 `hosts("flotilla:nope")=false`、factory 收到 `profile:"doubao"`）；`node --test test/fail-fast-unsupported-harness.test.mjs` → 6/6；`test/resolve-runner-harness-name.test.mjs` → 5/5；`scripts/test-flotilla-target-parse.mjs` → 8/8；`scripts/test-harness-hosted-here.mjs` → 18/18。
    - **review r4 must-fix #1 已修（2026-12-12 本轮复核，生产 allowlist 下翻面）**：`flotilla:<id>` 在 catalog 别名表的第二遍注册里被映射成 `<id>` 的 canonical（`lib/harness-catalog.js` BY_NAME），生产 allowlist 恰为 `{"acp-claude-code":["claude-code-acp"]}`（`fd-infra-deploy/all-services/prod/agent-runner-serving.yaml:223`）→ 旧行为把 `flotilla:claude-code` 解析成 `acp-claude-code`、`kind="acp"`，回合静默跑旧 acp.js 道（无 flotilla 记录/租约/证据）。现 `resolveName`（`agent-runner/harness/registry.js:137`）与 `harnessRoute`（`:269`）对 `flotilla` / `flotilla:` 前缀**短路**，profile 后缀保留给 `create()`；`flotilla:nope` 仍 `hosted=false`、不被改道。
    - 复跑（真实 allowlist 形状）：`node --input-type=module -e '...createHarnessRegistry({acpCommands:{"acp-claude-code":["claude-code-acp"]}}); harnessRoute(r,"flotilla:claude-code")'` → `{"harnessName":"flotilla:claude-code","hosted":true,"kind":"flotilla"}`；负例 `claude-code` → `{"harnessName":"acp-claude-code","kind":"acp"}`（既有语义未动）；`node --test scripts/test-harness-registry-flotilla.mjs agent-runner/test/flotilla-manager-route.test.mjs` → **11/11 pass**。
- [x] 14.4 **Claim-event 监听器接线**（2026-12-11 部分落：`ctx.flotillaObserve` 的生产 provider 已接——server.js 在 attachWorkerPool 前构造 `createClaimSessionObserver({ linkClaimSession })`，会话 store 每次成功写入即盖章 `task_claims.flotilla_session`（store.mjs 写观察者 → mirror → linkClaimSession，fail-open）；boot 冒烟通过。**2026-12-13 ①已落**：`ctx.flotillaLeaseListener` 在 `server.js:2465` 构造——`openFlotillaStore` 开 store → `createFlotilla` 拿 lease binding → `createLeaseEventListener` 订阅；turn-claim store 的 emit 回调（`:2493`）在 `ctx.broadcast` 之外 Fire `ctx.flotillaLeaseListener?.fire(ev)`，一条通道完成 bound→heartbeat→expired→taken_over→closed 全态迁移。lane off 时 `openFlotillaStore` 返回 null → `ctx.flotillaLeaseListener` 为 null → emit 回调零额外行为，旧车道字节不变。②的 link 半已删（2026-12-12），settle 手动路径判为非重复写者保留。未做：③ 两 claim 竞态验收。原因：③要真机并发回合验证）：`linkClaimSession` 有定义无调用方，`ctx.flotillaLinkClaim` 无 provider。改为 `createLeaseEventListener` 订阅 ledger 的 `task.claimed` / `task.settled` / lease-expiry 事件，一处完成 session 生命周期迁移，删掉 worker-slots 的手动 `linkClaim`/`settle`。验收：两 claim 竞态只触发一次 session 创建。
  - **2026-12-12 第二轮：`worker-slots.js` 的手动 `linkClaim` 路径已删**（②的 link 半）。它读 `ctx.flotillaLinkClaim`，全仓无 provider（`grep -rn flotillaLinkClaim` 仅命中该调用点），而 14.5 落地的写观察者已在每次 upsert 时经 `createClaimSessionObserver → linkClaimSession` 盖同一列——那 47 行是**同列第二写者**，删掉即消除双写风险。
  - **2026-12-12 第三轮：② 的 `settle` 手动路径判为「不是重复写者」（证据钉住，不改代码）**：`flotillaBinder.settle`（`server/worker-slots.js:445` 调用）只写**会话记录**——`agent-runner/flotilla/index.mjs:283-303` 走 `heartbeatTurn` / `expireTurn` / `closeTurn`，落 `flotilla_sessions.status/heartbeat_ts`；`task_claims.flotilla_session/flotilla_acp_session` 只由 `linkClaimSession` 写（`lib/wave-ledger.js:1915-1916` 是一条只 UPDATE 这两列的语句 + 记 `task.flotilla_session` 事件）。两张表、两组列，无同列第二写者 → 保留 settle 手动路径。
  - 仍未做：① `createLeaseEventListener` 生命周期收敛——**卡在通道本身，不是接线懒**：ledger 的 `task.claimed` / `task.settled` / `lease.expired` 是 `taskEvent(conn, …)` 写进 DB 的**行**（`lib/wave-ledger.js:1807`、`:1981`、`:2594`、`:2631`），仓内没有进程内事件总线；`createLeaseEventListener` 只暴露被动入口 `fire(event)`（`agent-runner/flotilla/lease-events.mjs:193`），**没有喂它的人**。接上 = 新写一个 DB 行读者（轮询/触发器）+ 定节拍，属新组件；其验收「两 claim 竞态只触发一次 session 创建」需要真并发回合（即 ③）。
  - 生产语义今天仍成立：claim 行是唯一时钟写者（`task_claims.heartbeat_at`），会话侧只在结算时写观察时刻；无双时钟漂移。③ 两 claim 竞态验收：needs-environment（真并发回合）。
- [x] 14.5 **租约时钟单一所有者**：`flotilla_sessions.heartbeat_ts` 与 `task_claims.heartbeat_at` 双时钟会漂移。改为 flotilla 从 claim 事件投影 heartbeat，或直接删 `heartbeat_ts` 列。验收：一处写入，两处可读。
  - **2026-12-12 完成（投影 API 就绪 + 单测钉住）；生产订阅未接线（review r4 should-fix #3，措辞按事实收敛）**
    - `agent-runner/flotilla/lease-events.mjs:113` `heartbeatAtOf()` 读 `heartbeat_at/heartbeatAt/claim_heartbeat_at`；`:170` 把该值随 heartbeat 事件交给 `lease.heartbeat({heartbeatAt})`。
    - `agent-runner/flotilla/lease-binding.mjs:284-293`：`leaseFactsFromTask` 读 claim 时钟；**2026-12-12 修正**——原来只认 `claimHeartbeatAt/claim_heartbeat_at/claim.heartbeatAt/claim.heartbeat_at`，而生产 `rowToTask()`（`lib/wave-ledger.js:1292`）把 `task_claims.heartbeat_at` 放在 `task.heartbeatAt`，全仓无 `claimHeartbeatAt` 生产者 → 投影在生产不可达（review notes must-fix #1）。现补 `task.heartbeatAt ?? task.heartbeat_at`。
    - `agent-runner/flotilla/index.mjs`：`heartbeat()` 用投影值写 `heartbeatTs`（有限数校验，非法结构化拒绝 `invalid_heartbeat_at`）；无投影值回落 `now()`。
    - **settle 不再吃 begin 的快照**（review notes should-fix #2）：`begin()` 曾把 claim 时钟存进 `bound.claimHeartbeatAt`，`settle()` 用它覆写 `heartbeatTs`——一个 40 分钟回合结算后心跳是 40 分钟前，`reapStale`（默认 300s）会把刚成功的会话判 `interrupted`。现 `settle` 只接受调用方传来的**当前** claim 心跳（`heartbeatAt` 选项），否则写 `now()`。`begin()` 返回值不再携带 `claimHeartbeatAt`。
    - 语义：`task_claims.heartbeat_at` 是唯一写者；claim 行与 `flotilla_sessions.heartbeat_ts`（投影）两处可读；staleness 判定以 `reapStale({claimHeartbeatAt})` 的 claim 值为权威（`lease-binding.mjs:262-265`）。
    - 验证：`node --test agent-runner/test/flotilla-lease-events.test.mjs` → **8/8 pass**；`node --test agent-runner/test/flotilla-lease.test.mjs` → **18/18**（新增真实 task 形状 `{attempt:4, heartbeatAt:1900}` → `claimHeartbeatAt:1900`；红绿已对照：改前 `claimHeartbeatAt:null` 报错）；`node --test agent-runner/test/flotilla-turn.test.mjs` → **19/19**（新增「长回合不把心跳回溯到回合开始」用例，红绿已对照）。
    - **生产接线为零（如实）**：`grep -rn "createLeaseEventListener" --include=*.js --include=*.mjs . | grep -v test` 仅命中 `agent-runner/flotilla/index.mjs` 的转出；`server/worker-slots.js:445` 的 settle 不传 `heartbeatAt` → 生产上 settle 写 `now()`（观察时刻）。今天**不构成双时钟**：`task_claims.heartbeat_at` 仍是唯一时钟写者（`lib/wave-ledger.js` 的 claim 心跳），会话侧只在结算时写观察值。**「从 claim 事件投影」的生产通道随 9.3 切流 / 14.4① 的 DB 行读者一起接**；在那之前本项只声称「投影 API 就绪 + 单测钉住」。
- [x] 14.6 **tide-dispatch 记录 flotilla session id**：`tide-dispatch.js` 的 `task.session` 事件记录 `facetSessionId`，补记 `flotillaSessionId` / `acpSessionId`。验收：dispatch 后 ledger 可查到三 id 对应关系。
  - **2026-12-12 完成（读侧 + 真实 worker 写入形状；review r4 should-fix #2 已修）**：`server/tide-dispatch.js:629-636` 在 `task.session` 事件里按存在性写 `facetSessionId`/`flotillaSessionId`/`acpSessionId`；真实 flotilla worker 不把 id 提到 result 顶层，而是 `server/worker-slots.js:445-470` 挂在 `detail.flotilla`（`flotillaEvidence()` 形状：`sessionId`/`acpSessionId`/`acpxRecordId`）→ dispatch 现在同时读 `result.flotillaSessionId ?? result.detail.flotilla.sessionId`（acp 同形），旧顶层形状仍兼容。
  - 用例：`server/tide-dispatch.test.js` 两条——顶层形状（"task.session event records facetSessionId, flotillaSessionId, acpSessionId"）+ worker 形状（"task.session event reads the worker-shaped detail.flotilla evidence"）。
  - 验证：`node --test server/tide-dispatch.test.js` → **14/14 pass**（原 13 + detail.flotilla 1）。
- [ ] 14.7 **Flotilla 运行时健康链探针**：除 11.1 的 harness-matrix 探针外，单独注册 `line: "paas（flotilla 会话层）"` 探针：store 可读写 + stale-owner fence 生效 + acpx queue owner 存活 + NDJSON 事件日志可读。初始 `probe_only`，reader 跑通后升 `electrified`。
  - **2026-12-12 状态：探针脚本已落并真跑（四判据全绿）；登记 BLOCKED（跨仓）**
    - 脚本：`scripts/probe-flotilla-runtime.mjs`（四态 0/1/2/3；检查 store 读写、stale-owner fence、NDJSON 可读、acpx pin、GC）。
    - **acpx 判据修复（review 第三轮 must-fix #1，连坏三轮）**：原 `await import("acpx/package.json")` 在 Node ≥22 抛 `ERR_IMPORT_ATTRIBUTE_MISSING`，被裸 catch 吞成「未安装」——acpx 明明已装（`node_modules/acpx` 版本 0.23.0）却永远 exit 2。现改 `createRequire(import.meta.url)("acpx/package.json").version`（`scripts/probe-flotilla-runtime.mjs:164`）。
    - 真跑（本机，修复后）：`FLOTILLA_ENABLED=1 node scripts/probe-flotilla-runtime.mjs --json` → **exit 0**（`all_checks_passed`）：`store.ok=true(backend=memory)`、`fence.ok=true(highVersionAccepted=true/lowVersionRejected=true)`、`ndjson.ok=true(session.bound)`、`acpxPin.ok=true(manifestPin=0.23.0, installedVersion=0.23.0)`、`gc.ok=true`；`FLOTILLA_ENABLED=0` → **exit 3 skipped**。
    - 判据回归钉住（它不能再靠人肉发现）：新增 `scripts/lib/probe-flotilla-runtime.test.mjs`（4/4）——① 证明 `import("acpx/package.json")` 仍会抛（修复为何需要）；② `createRequire` 读到的版本 == manifest pin；③ 探针端到端 exit 0 且 `acpxPin.ok=true`；④ lane off 时 exit 3 而非 1。**红绿对照已做**：临时改回坏 import → 该文件 3 pass / 1 fail（第 ③ 条红），改回 → 4/4 绿。复跑：`node --test scripts/lib/probe-flotilla-runtime.test.mjs`。
    - 缺口：`fd-infra-deploy/tools/chain-probes.json` 里**没有** flotilla 条目（该仓不在本工作树；`grep flotilla ../fd-infra-deploy/tools/chain-probes.json` 零命中）。登记表在独立仓 fd-infra-deploy，按 subproject-task 约束报调度岗，不在本簇改。
  - 解除条件：由持有 fd-infra-deploy 的 lane 在 `chain-probes.json` 加 `line:"paas（flotilla 会话层）"`、`state:"probe_only"`、`probe:"scripts/probe-flotilla-runtime.mjs"`；reader（daily CronJob）跑通后升 `electrified`。
- [x] 14.8 **两份 openspec 副本同步**（2026-12-11 核实权威方向）：**workspace 根 `openspec/` 才是权威**（e9 的勾注与提交都落这里，gitee finddata-openspec 仓）；`paas-tide/openspec/changes/flotilla-*/` 是落后拷贝（无第 14/15 组）。paas 分支那份删或加 README 指向根仓。验收：paas 副本不再诱骗实施者改错文件。
  - **2026-12-12 完成（本树已无副本）**：`git ls-tree HEAD --name-only | grep -i paas-tide` 无输出；`ls -d paas-tide` 无此目录。本工作树只有权威根 `openspec/changes/flotilla-multi-device-session-layer/`，实施者不会被落后副本引到错文件。
  - 复跑：`git ls-tree HEAD --name-only | grep -ci paas-tide` → `0`。

## 15. 消费侧断链审计（2026-12-11 第二轮挖掘）

- [ ] 15.1 **acp.js 退役的真实面是 19 个消费者迁移，不是删文件**（P0）：7.3 的验收「grep 为空」前提为假。非测试非脚本真消费者：`agent-runner/acp-task-runner.js`（tide-v2 的 ACPTaskRunner 直接吃 AcpHarnessAdapter）、`facet/cli/facet.js`（`openAcpSession` 手建 AcpHarnessAdapter——**facet chat --resume 全走这条**）、`server/tide-conductor-loop.js`、`agent-runner/harness/registry.js`、`packages/facet-kernel/src/index.js`（kernel 把 acp 当宿主适配器类）。改法：逐消费者决定迁移到 FlotillaAcpxAdapter 还是保留薄 ACP 直连（facet chat 单机模式可能就该留）；7.3 验收改为「逐一列出消费者去向 + 无意外残留」。验收：消费者去向表 + 各文件测试绿。
- [x] 15.2 **flotilla_sessions 与事件日志无 GC/retention**（P1）：`store.mjs` 有 `deleteSession` 但无 prune/retention；NDJSON 事件日志无限 append（acpx 自带 `prune --older-than` 我们没接）。加 `pruneSessions({olderThan, status})` + `pruneEvents({olderThan})`，默认保留期（如 closed 7 天 / events 与 session 同寿），挂 daily CronJob 或随 14.7 探针带。验收：构造过老记录 prune 后被删、新的保留。
  - **2026-12-12 完成（代码+读者面；daily 定时登记跟 14.7）**
    - `agent-runner/flotilla/store.mjs:251/450/629` 三个后端同签名 `pruneSessions({olderThan, now, dryRun})`（只删 closed/interrupted，active/resumed 保留）；`:738` `pruneEvents({olderThan, now, dryRun, dir, root})`。
    - CLI 读者面：`agent-runner/flotilla/index.mjs:823-843` `session prune --older-than <days> [--dry-run]`（默认事件保留期与 session 同寿）。
    - 探针带：`scripts/probe-flotilla-runtime.mjs` 的 `gc` 检查（真跑 evidence `gc.ok=true`）。
    - 验证：`node --test agent-runner/test/flotilla-store.test.mjs` → **30 pass / 1 skip**（skip=外部 PG；prune 用例覆盖三后端：过老 closed/interrupted 被删、active/resumed 保留、dry-run 只报不删）；`node --test agent-runner/test/flotilla-cli.test.mjs` → **12/12**（`session prune` dry-run/apply）。
  - 剩余：daily CronJob 读者登记在 fd-infra-deploy（与 14.7 同一跨仓缺口）。
- [x] 15.3 **facet CLI 会话旁路收敛**（P2）：`facetChatSessionStore()` 每 workspace 写 `.facet-chat-session.json`，与 flotilla store 并行两套记录。评估：单机 facet chat（无 tenant/cell）是否该直接走 flotilla SQLite 默认分区，`--resume last` 改查 flotilla；或明确注释「facet chat 是单机旁路、不进 flotilla」并在文档写明双轨理由。二选一，不留模糊。
  - **2026-12-12 完成（选「明确注释单机旁路」）**：`facet/cli/facet.js:6632-6636` 记录裁决原文——facet chat 是单机/单用户 CLI（无 tenant、无 cell、无 lease），flotilla session layer 的 resume/租约语义对它无对象；**保留旁路**，`.facet-chat-session.json` 仍是它的记录面。双轨不被误读为「同一 store 的两个入口」。
  - 复跑：`sed -n '6630,6640p' facet/cli/facet.js`（decision 注释在 `:6636`）。
- [ ] 15.4 **manager 桥接接口对照**（P2，14.2 的续）：真机轮验 acpx/runtime 实际导出（start/turn/stop 形状）与 FlotillaAcpxAdapter 的 createSession/sendPrompt 面之间的形变层；对照后再写 bridge，勿臆造。验收：bridge 有真机回合过。
  - **2026-12-11 BLOCKED（needs-environment）**：对照需要**已安装**的 `acpx/runtime` 才能 dump 真实导出形状；本机无 `node_modules`/acpx（无网络），任何形状描述都只能是臆造——而这一项存在的理由恰恰是「勿臆造」。**不写 bridge、不假勾。**
  - 解除条件：装了 `acpx@0.23.0` 的机器上 `node -e 'import("acpx/runtime").then(m=>console.log(Object.keys(m)))'` 并打印各导出签名 → 与 `FlotillaAcpxAdapter`（`agent-runner/flotilla/adapter.mjs`：`createSession`/`sendPrompt`/`cancel`/`setMode`/`setConfig`/`probe`/`subscribeEvents`）逐条对照成表 → 再写形变层，且桥接有一次真机回合通过。

## 16. 租户身份生产注入（2026-12-11 第三轮挖掘）

- [x] 16.1 **FLOTILLA_TENANT_ID / FLOTILLA_CELL_ID 生产零注入**（P0）：`grep FLOTILLA_TENANT_ID fd-infra-deploy` 零命中；`sessionIdentityFor` 的 fallback 是 `local`/cell-hex/"local"。多 cell 部署下所有会话落 `tenant=local`，**租户隔离在 spec 首条需求上静默失效**（两家客户的会话在同一分区，互相 visible 于 listSessions）。修法：gateway `spawner.js` 注入每 cell 环境时写 `FLOTILLA_TENANT_ID=sha256(email)`、`FLOTILLA_CELL_ID=cell-<id>`（与 PLATFORM_DATA_DIR 同源）；verify 加一条「单进程两个 tenant 的 listSessions 互不可见」集成测试。验收：部署 yaml 有 env、测试红绿对照。
  - **2026-12-12 完成（注入已落 + 隔离测试红绿）**
    - 注入面：`gateway/spawner.js:497-498` 在每 cell 的 spawn env 里写 `FLOTILLA_TENANT_ID: userId` / `FLOTILLA_CELL_ID: userId`；`userId = userIdFor(user.email)`（`spawner.js:28`：sha256(email.trim().toLowerCase())[:16]），与 `PLATFORM_DATA_DIR` 同一身份源。本仓没有独立部署 yaml——spawner 的 env 构造就是部署边界，故以代码行为准。
    - 隔离测试（红绿对照已存在）：`agent-runner/test/flotilla-store.test.mjs:56` 三后端参数化用例「two tenants sharing a task address never see each other」——A/B 两 tenant 同 task address 各自 `listSessions` 只能看到自己的记录。
    - 验证：`node --test agent-runner/test/flotilla-store.test.mjs` → **30 pass / 1 skip**（skip 为外部 PostgreSQL，非失败）。
  - 注：`fd-infra-deploy` 里的部署 yaml 若独立维护 env，归该仓 lane 核对；本仓侧注入点已存在。
- [x] 16.2 **fallback 必须可观测**（P1）：`tenantId=null` 回落 `local` 时打一条结构化 warn（`flotilla.tenant_fallback`），使「生产忘了配」在日志/探针上可见，而不是看 listSessions 才发现串台。验收：单测断言 warn 出现字段。
  - **2026-12-12 完成（提取纯函数 + 单测钉字段）**
    - `agent-runner/flotilla/index.mjs:375` 新增 `flotillaIdentityBootNotice(env)`：lane off → null；两 id 齐 → null；缺任一 → `{event:"flotilla.tenant_fallback", tenantId, cellId, missing:[缺的变量名], message}`；malformed switch 不冒充身份问题（留给 `flotillaConfigFromEnv` 的 laneError）。
    - `server.js:45` 引入、`:3397` 启动时 `console.warn(JSON.stringify(notice))`——原 inline 块收敛为同一实现，server 与单测不再各说一套。
    - 验证：`node --test agent-runner/test/flotilla-tenant-identity.test.mjs` → **5/5 pass**（缺两键、缺单键、两键齐、lane off、malformed switch，并断言 fallback 状态确为 `{tenantId:"local", cellId:"local"}`）。

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Handoff to finddata-e9 for tide dispatch execution (this change becomes the implementation target for tide-v2's ACP execution line).
- Verify the archived result in `openspec/changes/archive/YYYY-MM-DD-flotilla-multi-device-session-layer/`.