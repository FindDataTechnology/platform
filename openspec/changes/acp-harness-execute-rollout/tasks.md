# Tasks

## 1. catalog 执行面登记

- [ ] 1.1 核实三家 ACP 适配器公开文档（codex-acp / `gemini --acp` / hermes 适配器形态），定各家 `execute` 段字段值与能力位初值；hermes 适配器形态结论写入本 change notes
- [ ] 1.2 判定 kimi 可入性（install 面目录能否从公开文档核实）：可则加完整条目，不可则只加 execute 段并注明，均记入 notes
- [ ] 1.3 `lib/harness-catalog.json`：codex / gemini-cli / hermes 补成套 `execute` 段，kimi 按 1.2 结论处理；能力位（liveModelSwitch / sessionCancel / streaming / perSessionPersona）按 D3 如实填
- [ ] 1.4 `lib/harness-catalog.test.js`：加「execute 段成套性」不变量（adapter⇒layout+names 齐备、names 全部登记 alias）与「verified.execute 必须携带真跑 evidence」pin；跑红→绿

## 2. 物化层泛化

- [ ] 2.1 `agent-runner/compose-acp.js`：persona 文件与 skills/commands 落位改为消费 catalog `install` 落位声明（`instructionsFile` / `skillsDir` / `commandsDir`，re-root 到 workspace），claude-code 行为保持逐字节不变（`.facet-skills.json` 台账、管理块、旧形迁移三纪律原样）
- [ ] 2.2 `scripts/test-harness-materialize.mjs`：加 codex / gemini-cli fixture（AGENTS.md / GEMINI.md 落位断言 + 模块落位走 `moduleTarget` 断言）；跑全量物化测试对照 claude-code 零漂移
- [ ] 2.3 三件套齐备判定落地：托管集合 = catalog execute 段 ∧ allowlist 映射 ∧ layout 落位实现；缺任一不进 heartbeat（`scripts/test-harness-hosted-here.mjs` 加红→绿用例）

## 3. 执行面验证（criterion-must-fire-on-real-data）

- [ ] 3.1 `scripts/probe-harness-adapter-live.mjs`：加 codex / gemini-cli（及 kimi，若 1.2 可入）ACP 通道；本机 rig 真跑——真 turn 调 facet MCP 工具 + 双读数比对
- [ ] 3.2 evidence 写回：`evidence/harness-verification.json` 与 catalog `verified.execute`（at + evidence + blocker 如实）；rig 不可跑的项留 blocker 不虚报
- [ ] 3.3 `scripts/verify-harness-matrix.mjs` 的报告面含执行面档位，与 catalog verified 一致（pin 测试防漂移）

## 4. 部署与生产实证

- [ ] 4.1 部署仓 env：`AGENT_RUNNER_ACP_COMMANDS` 加三行（生产值）；runner 重启后 heartbeat 托管集合含三家（kubectl 实证，记 runbook 证据）
- [ ] 4.2 生产实证：部署一个声明 `harness: <三家之一>` 的最小 pack，A2A 真 turn 走通 + 结算 failed/成功口径与 dsh 一致
- [ ] 4.3 收尾：本仓提交（只 add 本 change 相关文件）+ 推 gitee + CI 绿；openspec validate --strict 通过后按流程归档
