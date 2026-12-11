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
  - **已知缺口（需调度岗定夺，不自行越界）**：单测放在 `scripts/lib/` 内，而 unit lane（`scripts/unit-shard.mjs` 的 `UNIT_DIRS`，只扫 `scripts/` 顶层与 `lib`/`test`/`server`…）**不递归 `scripts/lib/`**，所以 CI 不会跑它（也不会把它当 orphan 报警）。接线只需在 `UNIT_DIRS` 加一条 `scripts/lib` 或在 `scripts/` 顶层放一个转发的 `test-*.mjs`——两者都在本轮文件白名单之外。当前状态：本机 `node --test` 可跑且绿，CI 未接。
- [x] 11.3 文档 `docs/harness-delivery-matrix-continuous.md` 记录四面证据来源与排查手册，`cat` 验证
  - **2026-12-11 已落**：`docs/harness-delivery-matrix-continuous.md`（209 行）。九节：它答什么/不答什么（配置存在≠能力成立，`facet/cli/facet.js:4116`）→ 四面证据源表（含覆盖粒度 why）→ 取值语义（格级三态 + 面级四值，不取平均）→ artifact contract（`kind`/`version`/`source`/`ok`/`at`/`artifact`/`profiles`/`detail`）→ 怎么跑（含 `--print-runbook`、退出码 0/1/2）→ 告警（八个 `code` 语义，含 `no_webhook` 不谎报）→ 当前状态（本机 RED 原文 + 三处缺口与解除条件 + 11.1 跨仓未做）→ 排查手册 8 条（按 `reason` 现象分派）→ 与 `acpx:upgrade-check` / `generate-harness-matrix-doc.mjs` 的关系（**不是**同一个矩阵）
  - 复跑：`cat docs/harness-delivery-matrix-continuous.md`（已执行，209 行，表格与代码块完整）

## 12. Tide 侧：白盒可观测性接入审计链

- [x] 12.1 `lib/wave-ledger.js` task_claims 表加 `flotilla_session` 列（nullable，迁移脚本幂等），`sqlite3` 跑通
- [x] 12.2 `flotilla/store.mjs` upsert 时同步写回 `task_claims.flotilla_session`，单测验证
- [ ] 12.3 review/verify 岗工具面（`fleet-packs/tide/*`）新增「按 session 查事件日志」能力：输入 flotilla_session_id → 返回 acpx NDJSON 事件流片段（最近 N 条），ego 测试验证

## 13. 跨环境会话迁移 CLI

- [x] 13.1 `flotilla/index.mjs` 暴露 `exportSession` / `importSession` 为 CLI 子命令：`session export <sessionKey> --output <file>` / `session import <file> --target-key <sessionKey>`（另加 `session events`）
- [ ] 13.2 圆周验证：dev 导出 → staging 导入 → resume 成功，文档写入 `docs/flotilla-session-layer.md` 第「跨环境迁移」节

## 14. 实施审计后补漏（子代理调研发现）

- [ ] 14.1 **Flotilla adapter 独占 journal**：`FlotillaAcpxAdapter` 当前有自己的内存 `#sessions` Map，从不碰 store。持久化 `acpSessionId` 在 `acp.js` journal lane 和 `adapter.mjs` 两处实现。改为 adapter 从 store 读写 `acpSessionId`，`acp.js` 的 journal lane 成为死代码后随 7.3 删除。验收：`grep -c "acpxRecord\|acpSessionId" acp.js` = 0。
- [x] 14.2（2026-12-11 声明门已落：registry 注册 `kind: "flotilla"`（含 `flotilla:<profile>` 拼写）；hostabilityVerdict 接受 flotilla 无需 ACP argv、profile 按 catalog 白名单校验；未注入 factory 时 create() 结构化拒绝（UNSUPPORTED_HARNESS，不静默回落 ACP 道）；tide-topology 侧见 7.7；契约钉在 scripts/test-harness-registry-flotilla.mjs 3/3。**manager.js 的 FlotillaAcpxAdapter 构建路径未接**——FlotillaAcpxAdapter 接口是 createSession/sendPrompt，与 manager 消费的 start/turn/stop 不同形，需真机验证再桥接，勿臆造 wrapper。真机验收（pod 起 flotilla:doubao）仍待环境轮）**Runner hosting for `flotilla`**：registry 加 `kind: "flotilla"` 条目；`manager.js` 的 spawn 路径构建 `FlotillaAcpxAdapter` 并传 `spawnSpec.flotilla = {tenantId, cellId, taskAddress}`；`hostabilityVerdict` 接受 flotilla 无需 ACP argv；`tide-topology.js` 接受 `flotilla` / `flotilla:<profile>` 前缀。验收：`flotilla:doubao` 部署到 pod 真能起。
- [ ] 14.3 **生产 profile 解析**：`descriptor.harness = "flotilla:doubao"` → `spec.profile = "doubao"` 解析链接通（当前 `canonicalHarnessId` 返回 null，`flotillaTarget()` 只在测试里用）。验收：`agent-serving.js` 产出的 descriptor 能被 manager 正确路由。
- [~] 14.4 **Claim-event 监听器接线**（2026-12-11 部分落：`ctx.flotillaObserve` 的生产 provider 已接——server.js 在 attachWorkerPool 前构造 `createClaimSessionObserver({ linkClaimSession })`，会话 store 每次成功写入即盖章 `task_claims.flotilla_session`（store.mjs 写观察者 → mirror → linkClaimSession，fail-open）；boot 冒烟通过。**未做**：① 换成 `createLeaseEventListener` 订阅 `task.claimed`/`task.settled`/lease-expiry 的一处生命周期迁移；② 删 worker-slots 手动 linkClaim/settle 路径；③ 两 claim 竞态验收。原因：②③ 要真机并发回合验证，①是它的前置重构，先留诚实态）：`linkClaimSession` 有定义无调用方，`ctx.flotillaLinkClaim` 无 provider。改为 `createLeaseEventListener` 订阅 ledger 的 `task.claimed` / `task.settled` / lease-expiry 事件，一处完成 session 生命周期迁移，删掉 worker-slots 的手动 `linkClaim`/`settle`。验收：两 claim 竞态只触发一次 session 创建。
- [ ] 14.5 **租约时钟单一所有者**：`flotilla_sessions.heartbeat_ts` 与 `task_claims.heartbeat_at` 双时钟会漂移。改为 flotilla 从 claim 事件投影 heartbeat，或直接删 `heartbeat_ts` 列。验收：一处写入，两处可读。
- [ ] 14.6 **tide-dispatch 记录 flotilla session id**：`tide-dispatch.js` 的 `task.session` 事件记录 `facetSessionId`，补记 `flotillaSessionId` / `acpSessionId`。验收：dispatch 后 ledger 可查到三 id 对应关系。
- [ ] 14.7 **Flotilla 运行时健康链探针**：除 11.1 的 harness-matrix 探针外，单独注册 `line: "paas（flotilla 会话层）"` 探针：store 可读写 + stale-owner fence 生效 + acpx queue owner 存活 + NDJSON 事件日志可读。初始 `probe_only`，reader 跑通后升 `electrified`。
- [ ] 14.8 **两份 openspec 副本同步**（2026-12-11 核实权威方向）：**workspace 根 `openspec/` 才是权威**（e9 的勾注与提交都落这里，gitee finddata-openspec 仓）；`paas-tide/openspec/changes/flotilla-*/` 是落后拷贝（无第 14/15 组）。paas 分支那份删或加 README 指向根仓。验收：paas 副本不再诱骗实施者改错文件。

## 15. 消费侧断链审计（2026-12-11 第二轮挖掘）

- [ ] 15.1 **acp.js 退役的真实面是 19 个消费者迁移，不是删文件**（P0）：7.3 的验收「grep 为空」前提为假。非测试非脚本真消费者：`agent-runner/acp-task-runner.js`（tide-v2 的 ACPTaskRunner 直接吃 AcpHarnessAdapter）、`facet/cli/facet.js`（`openAcpSession` 手建 AcpHarnessAdapter——**facet chat --resume 全走这条**）、`server/tide-conductor-loop.js`、`agent-runner/harness/registry.js`、`packages/facet-kernel/src/index.js`（kernel 把 acp 当宿主适配器类）。改法：逐消费者决定迁移到 FlotillaAcpxAdapter 还是保留薄 ACP 直连（facet chat 单机模式可能就该留）；7.3 验收改为「逐一列出消费者去向 + 无意外残留」。验收：消费者去向表 + 各文件测试绿。
- [ ] 15.2 **flotilla_sessions 与事件日志无 GC/retention**（P1）：`store.mjs` 有 `deleteSession` 但无 prune/retention；NDJSON 事件日志无限 append（acpx 自带 `prune --older-than` 我们没接）。加 `pruneSessions({olderThan, status})` + `pruneEvents({olderThan})`，默认保留期（如 closed 7 天 / events 与 session 同寿），挂 daily CronJob 或随 14.7 探针带。验收：构造过老记录 prune 后被删、新的保留。
- [ ] 15.3 **facet CLI 会话旁路收敛**（P2）：`facetChatSessionStore()` 每 workspace 写 `.facet-chat-session.json`，与 flotilla store 并行两套记录。评估：单机 facet chat（无 tenant/cell）是否该直接走 flotilla SQLite 默认分区，`--resume last` 改查 flotilla；或明确注释「facet chat 是单机旁路、不进 flotilla」并在文档写明双轨理由。二选一，不留模糊。
- [ ] 15.4 **manager 桥接接口对照**（P2，14.2 的续）：真机轮验 acpx/runtime 实际导出（start/turn/stop 形状）与 FlotillaAcpxAdapter 的 createSession/sendPrompt 面之间的形变层；对照后再写 bridge，勿臆造。验收：bridge 有真机回合过。
  - **2026-12-11 BLOCKED（needs-environment）**：对照需要**已安装**的 `acpx/runtime` 才能 dump 真实导出形状；本机无 `node_modules`/acpx（无网络），任何形状描述都只能是臆造——而这一项存在的理由恰恰是「勿臆造」。**不写 bridge、不假勾。**
  - 解除条件：装了 `acpx@0.23.0` 的机器上 `node -e 'import("acpx/runtime").then(m=>console.log(Object.keys(m)))'` 并打印各导出签名 → 与 `FlotillaAcpxAdapter`（`agent-runner/flotilla/adapter.mjs`：`createSession`/`sendPrompt`/`cancel`/`setMode`/`setConfig`/`probe`/`subscribeEvents`）逐条对照成表 → 再写形变层，且桥接有一次真机回合通过。

## 16. 租户身份生产注入（2026-12-11 第三轮挖掘）

- [ ] 16.1 **FLOTILLA_TENANT_ID / FLOTILLA_CELL_ID 生产零注入**（P0）：`grep FLOTILLA_TENANT_ID fd-infra-deploy` 零命中；`sessionIdentityFor` 的 fallback 是 `local`/cell-hex/"local"。多 cell 部署下所有会话落 `tenant=local`，**租户隔离在 spec 首条需求上静默失效**（两家客户的会话在同一分区，互相 visible 于 listSessions）。修法：gateway `spawner.js` 注入每 cell 环境时写 `FLOTILLA_TENANT_ID=sha256(email)`、`FLOTILLA_CELL_ID=cell-<id>`（与 PLATFORM_DATA_DIR 同源）；verify 加一条「单进程两个 tenant 的 listSessions 互不可见」集成测试。验收：部署 yaml 有 env、测试红绿对照。
- [ ] 16.2 **fallback 必须可观测**（P1）：`tenantId=null` 回落 `local` 时打一条结构化 warn（`flotilla.tenant_fallback`），使「生产忘了配」在日志/探针上可见，而不是看 listSessions 才发现串台。验收：单测断言 warn 出现字段。

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Handoff to finddata-e9 for tide dispatch execution (this change becomes the implementation target for tide-v2's ACP execution line).
- Verify the archived result in `openspec/changes/archive/YYYY-MM-DD-flotilla-multi-device-session-layer/`.