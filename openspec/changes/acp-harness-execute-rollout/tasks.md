# Tasks

## 1. catalog 执行面登记（第一批：官方目录适配器）

- [x] 1.1 逐家核实第一批 8 家的 ACP 入口与能力位：codex（`codex-acp`）、gemini-cli（`gemini --acp`）、hermes（`hermes acp`）、opencode（`opencode acp`）、openclaw（`openclaw acp gateway bridge`）、pi（`pi-acp` adapter）、qoder（`qoder --acp`）、qwen（`qwen serve` 原生 ACP）；能力位（liveModelSwitch / sessionCancel / streaming / perSessionPersona）按各家实况填，结论写入 notes
  - 勾选证据（2026-12-08 主窗口）：`notes/2026-12-08-first-batch-verification.md` 逐家能力位矩阵（落盘对象=`lib/harness-catalog.json` `execute.capabilities`）；本机握手实测 qwen/opencode/qoder/openclaw `ok:true`，claude-code/codex/gemini-cli/hermes/kimi `timeout initialize`，pi `session/new -32603`（rig 环境事实，非协议错）。
- [x] 1.2 kimi（官方 `kimi acp`）与 doubao（`@bytedance/doubao-cli`）可入性判定：install 面能否从公开文档核实；可则加完整条目，不可则只加 execute 段并注明
  - 勾选证据（2026-12-08 主窗口，D4 降级后复核）：kimi 本机无 CLI、CLI 也无对应 config writer，install 面仅来自公开文档，故只落 **execute-only** 条目（`install=null`，`lib/harness-catalog.json` kimi 条；`lib/harness-catalog.test.js:37` pin 其**不在** install 集合）；doubao 无公开 ACP 入口，未加 execute 条目。结论见 `notes/2026-12-08-second-batch-verification.md` §4。
- [x] 1.3 `lib/harness-catalog.json`：第一批 8 家补成套 `execute` 段，kimi/doubao 按 1.2 结论处理
  - 勾选证据（2026-12-08 主窗口）：第一批 8 家 execute 段成套（`python3` 遍历 `lib/harness-catalog.json`：adapter/names/layout/capabilities 均非空）+ kimi execute-only 条目落盘；`node --test lib/harness-catalog.test.js` 13/13 pass。
- [x] 1.4 `lib/harness-catalog.test.js`：加「execute 段成套性」不变量（adapter⇒layout+names 齐备、names 全部登记 alias）与「verified.execute 必须携带真跑 evidence」pin；跑红→绿
  - 勾选证据（2026-12-08 主窗口）：不变量已在 `lib/harness-catalog.test.js`——`:88` adapter+layout+names 成套、`:98` names 回指自身 id、`:128-137` `verified.execute` 必须带真 turn evidence、`:141-150` layout 属已实现家族；`node --test lib/harness-catalog.test.js` 13/13 pass。
  - **2026-12-10 复核（本树 `67c5e380d`）**：`node --test lib/harness-catalog.test.js` 14/14 pass（不变量条数随 catalog 扩大 +1）。catalog 现状与上文 1.2/1.3 叙述有两处后置差异，均为后来者按证据落盘、非本 change 缺项：① `openclaw` 最终 `execute=null`（设计 blocker：ACP bridge 忽略 `session/new` 的 `mcpServers`，登记会静默丢 pack 工具，catalog `verified.blocker` 有记）；② `doubao` 后来以 `doubao acp serve` 真 turn 证据落了 `execute=full`（catalog `verified.evidence` 有记），1.2 的「未加 execute 条目」已被后续证据取代。kimi 维持 execute-only（`install=null`）。

## 2. catalog 执行面登记（第二批：社区适配器，质量待验）

- [x] 2.1 zcode（[william0wang/zcode-acp](https://github.com/william0wang/zcode-acp) ★113）：核适配器活跃度与协议版本，rig 真跑通过才登记 execute；不通过如实留 blocker
  - 勾选证据（2026-12-08 GitHub/npm 核实）：主适配器 william0wang/zcode-acp（TS，113★，pushed 2026-12-08，CI 活跃）+ 三个早期分叉（0/1/0★，2026-11-07~12-06）；npm `@wormw/zcode-cli` 镜像无 ACP stdio 入口。本机缺 zcode app-server binary，未完成 rig 双读数，`verified.execute=null`，blocker 写清解除条件（`lib/harness-catalog.json` zcode 条；notes §1）。
- [x] 2.2 trae / workbuddy（社区插件仅 ★0-6）：同上，质量不达标就明确留 blocker，不虚报
  - 勾选证据（2026-12-08 核实）：trae 无官方 ACP 适配器，仅第三方 traex provider 镜像（非 Trae 自身 agent 入口），本机无 trae CLI；workbuddy `@tencent-ai/codebuddy-code` 2.190.0 存在但 GUI 未装、CLI 被边缘 WAF 403。两家 `execute=null`，blocker 含版本/星数/最后提交与解除条件（catalog trae/workbuddy 条；notes §1）。
- [x] 2.3 第二批结论（含未通过项及其理由）写入本 change notes，catalog 按结论落盘
  - 勾选证据：`notes/2026-12-08-second-batch-verification.md` §1 第二批外部核实 + §2 rig 结论；catalog 各条 `verified.execute/blocker` 与之一致，`node --test lib/harness-catalog.test.js` 13/13、`scripts/test-harness-verification-pin.mjs` 2/2 pass。

## 3. 物化层泛化

- [x] 3.1 `agent-runner/compose-acp.js`：persona 文件与 skills/commands 落位改为消费 catalog `install` 落位声明（`instructionsFile` / `skillsDir` / `commandsDir`，re-root 到 workspace），claude-code 行为保持逐字节不变（`.facet-skills.json` 台账、管理块、旧形迁移三纪律原样）
- [x] 3.2 `scripts/test-harness-materialize.mjs`：加 codex / gemini-cli / opencode fixture（AGENTS.md / GEMINI.md 等落位断言 + 模块落位走 `moduleTarget` 断言）；跑全量物化测试对照 claude-code 零漂移
  - 勾选证据（2026-12-09）：persona/skills fixture `:243-291`（AGENTS.md/GEMINI.md/`.config/opencode`），模块落位 `:309-363` 按 `moduleTarget(harness,kind)` 派生期望路径，claude-code 零漂移 `:365-381`；`node --test scripts/test-harness-materialize.mjs` 通过。
- [x] 3.3 三件套齐备判定落地：托管集合 = catalog execute 段 ∧ allowlist 映射 ∧ layout 落位实现；缺任一不进 heartbeat（`scripts/test-harness-hosted-here.mjs` 加红→绿用例）
  - 勾选证据（2026-12-09）：`agent-runner/harness/registry.js` `hostabilityVerdict(name,{acpCommands,execute})` 逐腿判定（catalog execute / layout / allowlist）+ `layoutIsImplemented`；`names()` 只上报 hosted；`scripts/test-harness-hosted-here.mjs` 五条用例（三件套齐→hosted；缺 allowlist；缺 layout；缺 execute 段；catalog 外名字）。

## 4. 执行面验证（criterion-must-fire-on-real-data）

- [x] 4.1 `scripts/probe-harness-adapter-live.mjs`：逐家加 ACP 通道（第一批全量 + 第二批通过项）；本机 rig 真跑——真 turn 调 facet MCP 工具 + 双读数比对
  - 勾选证据（探针 CPI_YOY country 1 @2024-02-01，直连基线 0.7；model=deepseek-v4.1-flash endpoint=https://router.finddatatech.cloud，`FACET_VERIFY_RUNS=2` 双读数）：通过 full/full = gemini-cli、qwen、opencode、hermes；BLOCKED_TURN = qoder（两次无标记、进程超时退出、代理未回响应）、pi（两次 exit 1，尾部 `403: {"message":"terminated"}`，WAF 终止）；无本机 binary/适配器的家不跑真 turn，`execute=null`。握手探针 `scripts/probe-acp-handshake.mjs` 10 条结果见 `evidence/acp-handshake-2026-12-08.jsonl`；rig 报告 `evidence/harness-verification.json`。
  - **2026-12-20 补证（撤掉第二落位表）**：握手探针原先自带手写 `ENTRIES` 表（cmd+argv），与 catalog `execute.names[0]` / `execute.acpArgs` 构成第二真源；以当前 catalog 回放该表实测漂移 **2 条**——`openclaw` 被探但无 execute 段，`doubao`（早已 `execute=full`）根本没被探。改为 `resolveAcpProbeEntries(catalog)` 派生（无桥接即 `names[0]`+`acpArgs`；`PROBE_BRIDGES` 仅保留三条必须解释的：claude-code 取 allowlist 二进制、codex/pi 走 npm），`acpProbeDrift()` 把「探针表 ≠ catalog」变成可红断言；未注册候选走 `--candidate id=cmd[:arg...]` 命令行临时输入（不进仓、不参与漂移判定）。证据：`node --test scripts/test-harness-adapter.mjs` **27/27 pass**（新增 4 条：全 ACP 记录覆盖、argv 逐家对拍、漂移红例、npx 桥接命名），旧表回放红例输出见 `notes/verify-20261220-probe-catalog-derivation.md`。真 turn 未复跑（需凭据/二进制，仍归 5.1/5.2 环境门）。
- [x] 4.2 evidence 写回：`evidence/harness-verification.json` 与 catalog `verified.execute`（at + evidence + blocker 如实）；rig 不可跑的项留 blocker 不虚报
  - 勾选证据：`lib/harness-catalog.json` 通过项 `verified.install/execute=full` + at=2026-12-08 + 双读数 evidence；阻塞项 `execute=null`，blocker 含分类/model/endpoint/attempts/解除条件；未跑通家 `verified.execute=null`，诚实留白。`node scripts/test-harness-verification-pin.mjs` 2/2 pass。
- [x] 4.3 `scripts/verify-harness-matrix.mjs` 的报告面含执行面档位，与 catalog verified 一致（pin 测试防漂移）
  - 勾选证据：`scripts/verify-harness-matrix.mjs` 默认 v4.1-flash、`RUNS=2`、entry 记录 model/endpoint/attempts/httpStatus/upstream，`BLOCKED_UPSTREAM`/`BLOCKED_TURN` 分类；`node --check` 通过；pin 测试 2/2 pass。

## 5. 部署与生产实证

- [~] 5.1 部署仓 env：`AGENT_RUNNER_ACP_COMMANDS` 按第一批通过项加分批条目（生产值）；runner 重启后 heartbeat 托管集合核对（kubectl 实证，记 runbook 证据）
  - **已勾（镜像/二进制/托管口径，第二片 `platform:sha-743d34c` 真机）**：四家 bin 均在 PATH 且版本可核（claude-code-acp 0.16.2、gemini-cli 0.72.1、qwen 0.28.7、opencode 1.17.3）；两 runner 实测托管集合 `names()=["dsh","acp-claude-code"]`，allowlist 仅 `{"acp-claude-code":["claude-code-acp"]}`。证据：`notes/2026-12-08-second-pod-real-machine.md` §1/§4.1，原件 `evidence/pod-handshake-2026-12-08.json`。
  - **仍 BLOCKED（未放档位）**：gemini/qwen/opencode 写入 allowlist 这一步未做，不扩 `agent-runner-serving-env` secret。分项结论见 `notes/2026-12-08-qwen-canary-blocked.md` 与 `notes/2026-12-08-qwen-retry-f4-gemini-probe.md`：
    - gemini-cli `BLOCKED_EXTERNAL`：桥接 session/new `-32000 Gemini API key is missing or not configured`；萬星 `/v1beta/models`、`generateContent`、`/v1/chat/completions` 均 **503 No available Gemini accounts**（网关池空）。解除：路线 A 池内补 group 21 gemini 账号；路线 B 注入原生 `GEMINI_API_KEY`/`GOOGLE_API_KEY`，或 `GOOGLE_GEMINI_BASE_URL`+映射 key（Vertex 需 `GOOGLE_CLOUD_PROJECT/LOCATION/ACCESS_TOKEN`）。
    - opencode `BLOCKED_EXTERNAL`：session/new 通，provider 鉴权首 prompt 才暴露；需镜像内固定 provider 映射与 auth（`ANTHROPIC_*`/`OPENAI_*`）。
    - qwen：计费阻塞已解除（standing 充值 + rig key id 437 实测 200）；双通道探针真 turn 已通（direct `end_turn`、adapter 回包 `就绪`）。**仍未入 allowlist**：runner-c 无 qwen registry 条目，需批准后补带有效 `billing_key_ref` 的 pack 条目 + `AGENT_RUNNER_ACP_COMMANDS` 映射，再走 A2A 真 turn。独立适配项（setModel）：代码层已落地 tuple→裸模型 id 候选回退（2026-12-10，`agent-runner/harness/acp.js:758-780`，单测 `test/acp-usage-model.test.mjs:163,227`），全部候选被拒时仍回退代理默认模型并留 reason；qwen 真机接受的形态待 A2A 真 turn 证实。
  - 本分支未改 allowlist、未改 secret、未 bump 部署仓，回滚点 `sha-2962897` 未触碰。
- [~] 5.2 生产实证：部署一个声明已接 harness 的最小 pack，A2A 真 turn 走通 + 结算 failed/成功口径与 dsh 一致
  - **已勾（claude-code 参照车道）**：最小 pack `/packs/g_zslHvsh-9LgomV6rP6PQ/acp-alpha`（`harness=acp-claude-code`）A2A `message/send` 真 turn 200，assistant 文本 `sh4-甲：就绪。`，task_id 下发；meter 行 `ok:true, durationMs:18075, cpuMs:100, memMbMs:1348140.82, model:deepseek-v4.1-flash`。结算成功/失败口径与 dsh 走同一 `manager.turn` 路径（成功 `manager.js:1138-1151`，失败 `:1200-1205`）。原件 `evidence/a2a-claude-turn-2026-12-08.json`、`evidence/settlement-rows-2026-12-08.txt`。
  - **F4 token 计量（部分落地，详见 F4 与 notes §3）**：适配器已补「响应 `usage` 优先、回退 chunk `_meta.usage`」取值；qwen 补丁适配器真 turn usage 非 null（`totalTokens=12799`，`notes §3.2`）。claude-code-acp 0.16.2 桥接不上报 usage（响应体/流内/`usage_update` 均空），该车道 `tokens:null` 维持阻塞，待桥接版本暴露 usage；在此之前 claude ACP 行不计入 5.2 token 成功口径。成败判定与 duration/cpu/mem/model 结构两侧与 dsh 一致。
  - **仍 BLOCKED**：
    - qwen：探针双通道 turn 已通；仍缺带有效 `billing_key_ref` 的 runner-c qwen pack 条目与 allowlist 映射，A2A 真 turn + 双读数 direct=/marker= + meter 行待补。
    - gemini/opencode：待凭据/ provider 映射落地后补最小 pack 真 turn。
- [ ] 5.3 收尾：本仓提交（只 add 本 change 相关文件）+ 推 gitee + CI 绿；openspec validate --strict 通过后按流程归档
  - **validate 真跑（2026-12-11，本树 `731863a65`，`openspec` 2.1.0）**：`openspec validate acp-harness-execute-rollout --strict`
    → 输出 `Change 'acp-harness-execute-rollout' is valid`，exit 0。
  - **提交/推送状态核对（2026-12-11，`git ls-remote gitee` + 逐条 `git merge-base --is-ancestor`）**：
    live tip `refs/heads/integrate/tide` = `731863a65abb1e782a8d52b1b6dfdba7f4900d11`，与本树 `HEAD` **逐 sha 相同**，本地领先 0 条（`git rev-list --count 731863a65..HEAD` = 0）；
    触及 `openspec/changes/acp-harness-execute-rollout/` 的 **19/19** 条提交全部是该 tip 的祖先 ⇒ 已全在 gitee。
    旧车道 `refs/heads/integrate/acp-rollout`（`5b7987d97`，2026-12-08）只含其中 **11** 条，已被 `integrate/tide` 取代
    （`b6423a2d3`/`97f13c023`/`28e70db9f` 等 8 条只在 `integrate/tide` 上）——上文曾把 `integrate/acp-rollout` 当推送分支的叙述据此作废。
  - **仍 BLOCKED（needs-environment，本机不可验，故本条保持未勾）**：① **CI 绿**——需该 tip 在 GitHub CI 真跑，本机 8GB 禁跑全量；
    ② **归档**——`openspec archive` + spec delta 落 `openspec/specs/`，等 qwen/gemini/opencode 真 turn 收口且主理人合并后执行。

## 6. 后续 follow-up（凭据/计费/计量到位后再开，不阻塞本 change 归档判定以外的承诺）

- [ ] F1 gemini-cli 凭据：萬星 gemini 池当前 **503 No available Gemini accounts**（`/v1beta/models`、`generateContent`、`/v1/chat/completions` 实测）。解除二选一：A 池内补 group 21 gemini 账号/key；B 注入原生 `GEMINI_API_KEY`（主）/`GOOGLE_API_KEY`（回退），或 `GOOGLE_GEMINI_BASE_URL`+映射 key；Vertex 路线 `VERTEX_AI`/`VERTEX_BASE_URL`/`GOOGLE_CLOUD_PROJECT`/`GOOGLE_CLOUD_LOCATION`/`GOOGLE_CLOUD_ACCESS_TOKEN`。验：握手 session/new 不再 `-32000`，再走最小 pack 真 turn。
- [ ] F2 opencode provider 映射：镜像内固定 provider→模型映射与 auth（`ANTHROPIC_*` 或 `OPENAI_*` 按 provider）；首个 prompt 暴露鉴权成败后再评估入 allowlist。
- [~] F3 qwen 计费/上架：standing 充值后探针双通道 turn 已通（`notes/2026-12-08-qwen-retry-f4-gemini-probe.md` §1）。剩余：部署带有效 `billing_key_ref` 的 runner-c qwen pack 条目 + allowlist `AGENT_RUNNER_ACP_COMMANDS` 映射（需 MainAgent 批准），再补 A2A 真 turn、双读数 direct=/marker=、meter 行与结算口径对照。独立适配项（setModel）：**代码层已落地候选回退**——tuple 被 `-32602` 拒后按序试裸模型 id 并记录实际生效形态（2026-12-10，`agent-runner/harness/acp.js:758-780` `setModel`，单测 `test/acp-usage-model.test.mjs:163,227`，`node --test test/acp-usage-model.test.mjs` 6/6 pass）；真机接受形态待 A2A 真 turn 证实，未证实前不据此改判 catalog `liveModelSwitch`。ACP 条目 billing ref 审计见 `notes/2026-12-08-acp-billing-ref-audit.md`；哑弹 `harness-adapter-probe-20261206/acp-side` 已禁用。
- [~] F4 ACP token 计量：适配器取值已落地（`acp.js:818,836-840,873`）——`session/prompt` 响应 `usage` 优先，回退 chunk `_meta.usage`；单测 `test/acp-usage-model.test.mjs` 6/6（4 条 usage + 2 条 setModel 形态回退，2026-12-10 复跑；2026-12-08 时为 4/4）；qwen 补丁适配器真 turn `totalTokens=12799` 非 null。**未全绿阻塞**：claude-code-acp 0.16.2 桥接不上报 usage（响应体/流内/`usage_update` 均空），该车道 `tokens:null` 待桥接版本暴露 usage 后自动生效；在此之前 claude ACP 行不计入 5.2 token 成功口径。
- [ ] F5 无 ref 条目看护：`acp-perm-pub-202612061257/acp`、`harness-adapter-probe-20261014/acp-side` 两条保持 disabled；**重新启用前必须先补有效 `billing_key_ref`**，否则回退 standing 凭据复现 403。standing `ANTHROPIC_API_KEY` 余额不足是当前 ACP 面系统级单点，所有无 ref 条目都依赖它（见审计 notes §3 BLOCKERS 结论）。
