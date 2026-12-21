---
story: none
story_exempt_reason: "纯工具/测试基建：按用户 2026-12-22 指令停用 doubao-cdp 主通道、切到 doubao-acp，并允许大卡走 doubao-acp、小时窗上限 100 次"
---

# Proposal: tide-doubao-acp-bigcards-switch — 停用 doubao-cdp，大卡改走 doubao-acp（100/h）

## Why

用户 2026-12-22 明确指令：先把豆包 CDP 停用，全部换豆包 ACP；随后补充要求「现在允许给豆包的 ACP 派大卡，然后一个小时的使用量不要超过 100 次」。当前主线 `tieredHarnessBySize` 仍把大卡硬编码为 `doubao-cdp`，旧别名 `doubao` 也归一为 `doubao-cdp`；只改 `priority` 无法阻止大卡/声明卡落到 CDP，也缺少「临时退役某 harness」的配置面。

## What Changes

1. `facet/cli/harness-config.mjs`：配置新增 `disabledHarnesses`（读/写/校验），用于临时退役通道。
2. `scripts/lib/harness-tiering.mjs`：
   - 新增 `applyDisabledHarnessRemap`：解析结果命中禁用通道时，改落 `priority` 首个未禁用通道；
   - `DOUBAO_PRIMARY_HARNESSES` 覆盖 `doubao-cdp`/`doubao-acp`，大卡容量兜底与 429 优先 codex/claude 对两条豆包主通道一致生效（小时窗 nearFull=cap-2）。
3. `scripts/tide-run-backlog.mjs`：卡级解析的 ladder 剔除 `disabledHarnesses`；`base`/`final` 做禁用重映射，使声明 `doubao` 与大卡体量分层都真实落到 `doubao-acp`（记账/限额/执行同一张脸）；`resolveEffectiveCardHarness` 对大卡 + 豆包主通道都查预算并触发兜底池。
4. 测试：`scripts/test-harness-tiering.mjs`、`scripts/test-agent-harness-layer.mjs`、`facet/cli/harness-config.test.mjs` 覆盖禁用重映射、大卡 ACP 100/h nearFull=98 溢出 codex/claude、配置 round-trip。
5. 运维面（本机 `~/.facet/harness.json`，不在仓内）：`disabledHarnesses=["doubao-cdp"]`，`priority=["doubao-acp","codex-acp","claude-acp"]`，`limits.perHarnessPerHour["doubao-acp"]=100`；保留 `big-card-fallback` 池 `{codex-acp,claude-acp}`、maxLive=8。

## 判据

- `node --test scripts/test-harness-tiering.mjs scripts/test-agent-harness-layer.mjs facet/cli/harness-config.test.mjs` 全绿。
- 配置 `disabledHarnesses=["doubao-cdp"]` 下：大卡/声明 `doubao` 卡输出 `harness=doubao-acp`；`doubao-acp` 98/100 触发大卡溢出到 `codex-acp`。
- 运行泵同步后：`~/.facet/harness.json` 生效，新派 Doubao 卡不再出现 `doubao-cdp` / CDP bridge，`doubao-acp` 小时窗上限 100。

## Out of scope

- 不删除 `doubao-cdp` 代码与历史台账行，保留随时恢复能力。
- 不改总并发/池上限 8；不修改 blueprint 校验与 gate 流程。