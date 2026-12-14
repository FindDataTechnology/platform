---
story: none
story_exempt_reason: "预算记账与路由机制面，产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-harness-accounting-per-card

## Why（2026-12-14 04:40，finddata-39 病历 + 我方代码核实）

**声明 claude 的卡被 doubao 的小时闸误杀**，实测：`bl-tide-blocked-reclaim-guard--1.1`
顶部解析 `harness=claude(declared)`，但 lane 级 admit 拒绝理由 =
`max-new-per-hour-for-harness`（doubao 窗 29/30 满）。机理三层叠加：

1. **轮级 harness 逐拍翻转**（scripts/tide-drive.mjs:153-167 `harnessForRound`）：
   `win>=28 && claudeCredentialsVisible && clLive<8` → claude，否则 doubao。
   claude live 在 7-8 震荡 ⇒ 轮级 harness 逐拍翻转；`clLive<8` 阈值是 lane 目标
   14/18 之前的漏网。
2. **admit 按轮级记账**（scripts/tide-run-backlog.mjs:3713-3721）：`agent:
   resolvedHarnessName`（轮级）+ `perHourForHarness: harnessCaps.perHarnessPerHour`
   （在 3481-3487 按轮级 harness 求一次）。卡级 `taskHarness` 在 :3241-3252 才解析，
   晚于/独立于 admit —— 声明 claude 的卡落在 doubao 拍时，被 doubao 窗逐拍误杀，
   下一拍翻到 claude 才能拾取。
3. **steward 硬编码 doubao**（:925 `"--harness", p.mode === "steward" ? "doubao" : harness`）
   —— 连 steward 轮都被钉回 doubao，绕开 rolePrefs（其配置全部 claude+fable）。

代价：声明 claude 的卡延迟到下一个 claude 拍（今晚数十次），并让 doubao 余量
（用户明示额度将尽）被无谓消耗。

## What Changes

1. **admit 按卡的最终 harness 记账**：admitSession 的 `agent` 与 caps 取自该卡的
   `taskHarness` 解析结果（declared > 大卡保护 > 岗位偏好 > 档位兜底），轮级 harness
   只作为无卡级信息时的兜底。caps 逐卡取 `harnessLimitFor(cardHarness.name)`。
2. **harnessForRound 尊重 priority 与余额**：读 `~/.facet/harness.json` 的
   `priority` 与 `perHarnessPerHour`；doubao 窗满（或接近满）时稳定选下一个可用
   harness，不做逐拍翻转。`clLive<8` 阈值改为读 perHarness 配置
   （claude:18 当前），不再硬编码。
3. **steward 不再硬编码 doubao**：删除 :925 的三目，steward 走 rolePrefs
   （配置面已是 claude+fable）。

## 判据

- 正例：doubao 窗满时派一张声明 claude 的卡 → admit 以 claude 记账并成功。
- 正例：轮级 harness 连续 N 拍稳定（不因 clLive 在阈值附近震荡翻转）。
- 负例：无卡级声明的卡沿用轮级/档位兜底，行为与现状一致。
- 负例：doubao 窗未满时 doubao 卡照常走 doubao 闸。
