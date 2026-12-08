# Tasks

## 1. catalog 执行面登记（第一批：官方目录适配器）

- [x] 1.1 逐家核实第一批 8 家的 ACP 入口与能力位：codex（`codex-acp`）、gemini-cli（`gemini --acp`）、hermes（`hermes acp`）、opencode（`opencode acp`）、openclaw（`openclaw acp gateway bridge`）、pi（`pi-acp` adapter）、qoder（`qoder --acp`）、qwen（`qwen serve` 原生 ACP）；能力位（liveModelSwitch / sessionCancel / streaming / perSessionPersona）按各家实况填，结论写入 notes
  - 勾选证据（2026-12-08 主窗口）：`notes/2026-12-08-first-batch-verification.md` 逐家能力位矩阵（落盘对象=`lib/harness-catalog.json` `execute.capabilities`）；本机握手实测 qwen/opencode/qoder/openclaw `ok:true`，claude-code/codex/gemini-cli/hermes/kimi `timeout initialize`，pi `session/new -32603`（rig 环境事实，非协议错）。
- [x] 1.2 kimi（官方 `kimi acp`）与 doubao（`@bytedance/doubao-cli`）可入性判定：install 面能否从公开文档核实；可则加完整条目，不可则只加 execute 段并注明
  - 勾选证据（2026-12-08 主窗口）：kimi 已加完整条目（`install`+`execute` 俱在；`lib/harness-catalog.test.js:37` pin 其 id）；doubao 无公开 ACP 入口，未加 execute 条目（结论记入 notes 同一文件）。
- [x] 1.3 `lib/harness-catalog.json`：第一批 8 家补成套 `execute` 段，kimi/doubao 按 1.2 结论处理
  - 勾选证据（2026-12-08 主窗口）：第一批 8 家 execute 段成套（`python3` 遍历 `lib/harness-catalog.json`：adapter/names/layout/capabilities 均非空）+ kimi 条目落盘；`node --test lib/harness-catalog.test.js` 10/10 pass。
- [x] 1.4 `lib/harness-catalog.test.js`：加「execute 段成套性」不变量（adapter⇒layout+names 齐备、names 全部登记 alias）与「verified.execute 必须携带真跑 evidence」pin；跑红→绿
  - 勾选证据（2026-12-08 主窗口）：三个不变量已在 `lib/harness-catalog.test.js`——`:84` adapter+layout+names 成套、`:94` names 回指自身 id、`:102-111` `verified.execute` 必须带真 turn evidence；`node --test lib/harness-catalog.test.js` 10/10 pass。

## 2. catalog 执行面登记（第二批：社区适配器，质量待验）

- [ ] 2.1 zcode（[william0wang/zcode-acp](https://github.com/william0wang/zcode-acp) ★113）：核适配器活跃度与协议版本，rig 真跑通过才登记 execute；不通过如实留 blocker
- [ ] 2.2 trae / workbuddy（社区插件仅 ★0-6）：同上，质量不达标就明确留 blocker，不虚报
- [ ] 2.3 第二批结论（含未通过项及其理由）写入本 change notes，catalog 按结论落盘

## 3. 物化层泛化

- [ ] 3.1 `agent-runner/compose-acp.js`：persona 文件与 skills/commands 落位改为消费 catalog `install` 落位声明（`instructionsFile` / `skillsDir` / `commandsDir`，re-root 到 workspace），claude-code 行为保持逐字节不变（`.facet-skills.json` 台账、管理块、旧形迁移三纪律原样）
- [x] 3.2 `scripts/test-harness-materialize.mjs`：加 codex / gemini-cli / opencode fixture（AGENTS.md / GEMINI.md 等落位断言 + 模块落位走 `moduleTarget` 断言）；跑全量物化测试对照 claude-code 零漂移
  - 勾选证据（2026-12-09 子窗口）：persona/skills fixture `:243-291`（AGENTS.md/GEMINI.md/`.config/opencode`），模块落位 `:309-363` 按 `moduleTarget(harness,kind)` 派生期望路径（真 materialize 断言 instructions/commands/rules/subagents 落盘），claude-code 零漂移 `:365-381`；`node --test scripts/test-harness-materialize.mjs` 16/16 pass。
- [x] 3.3 三件套齐备判定落地：托管集合 = catalog execute 段 ∧ allowlist 映射 ∧ layout 落位实现；缺任一不进 heartbeat（`scripts/test-harness-hosted-here.mjs` 加红→绿用例）
  - 勾选证据（2026-12-09 子窗口）：`agent-runner/harness/registry.js:27` `hostabilityVerdict(name,{acpCommands,execute})` 逐腿判定（catalog execute / layout / allowlist），`names()` 只上报 hosted；`scripts/test-harness-hosted-here.mjs:173-216` 五条用例（三件套齐→hosted；缺 allowlist；缺 layout；缺 execute 段；catalog 外名字）；`node --test scripts/test-harness-hosted-here.mjs` 18/18 pass；`node --test agent-runner/test/*.test.mjs` 64 pass / 1 skipped。

## 4. 执行面验证（criterion-must-fire-on-real-data）

- [ ] 4.1 `scripts/probe-harness-adapter-live.mjs`：逐家加 ACP 通道（第一批全量 + 第二批通过项）；本机 rig 真跑——真 turn 调 facet MCP 工具 + 双读数比对
- [ ] 4.2 evidence 写回：`evidence/harness-verification.json` 与 catalog `verified.execute`（at + evidence + blocker 如实）；rig 不可跑的项留 blocker 不虚报
- [ ] 4.3 `scripts/verify-harness-matrix.mjs` 的报告面含执行面档位，与 catalog verified 一致（pin 测试防漂移）

## 5. 部署与生产实证

- [ ] 5.1 部署仓 env：`AGENT_RUNNER_ACP_COMMANDS` 按第一批通过项加分批条目（生产值）；runner 重启后 heartbeat 托管集合核对（kubectl 实证，记 runbook 证据）
- [ ] 5.2 生产实证：部署一个声明已接 harness 的最小 pack，A2A 真 turn 走通 + 结算 failed/成功口径与 dsh 一致
- [ ] 5.3 收尾：本仓提交（只 add 本 change 相关文件）+ 推 gitee + CI 绿；openspec validate --strict 通过后按流程归档
