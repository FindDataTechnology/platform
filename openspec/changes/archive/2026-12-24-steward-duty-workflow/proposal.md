# Proposal: steward-duty-workflow — 主理人团队独立跑完一轮值守的工作流

## Why

2026-12-23 `steward-team-duty` 落主线后，「谁持有值守能力」已有解析器（`lib/steward-team-duty.js`），但「一轮值守怎样自己跑完」还没有可执行的工作流：采集、能力选岗、真实 ACP 回合、契约校验与报告落盘都还散落在一次手动验证脚本里。2026-12-24 `facet-work-runtime` 已上架（`facet work` CLI 用户可见可跑），用户要求把当前所有定时任务职责固化为主理人团队可独立运行的 pack/工作流并验证至少一轮，通过后才暂停外部 cron。

## What Changes

1. **值守工作流库** `lib/steward-duty-workflow.js`：只读遥测采集 `collectTideWatchInput`（泵心跳/进程、磁盘、load、swap、`facet work list`、`tide status --json`；每个探针独立失败为 `ok:false`/`flags`，不伪造健康读数）、值守 JSON 契约解析 `parseDutyJsonFromText` 与校验 `validateDutyOutput`、报告文件名生成。
2. **值守运行器** `scripts/steward-duty-run.mjs`：`--duty tide-watch|tide-diagnose` → 采集（或 `--fixture`）→ `planDutyRun` 按能力选岗 → `facet chat --harness <h> --pack packs/facet-steward-team/manifest.json --agent <resolved role> --prompt <duty prompt> --json` → 契约校验 → 报告写 `~/.facet/data/steward-duty/reports/<stamp>-<duty>-<status>.json`（`steward-duty-report/1`）。
3. **退出码语义**（绝不把 unknown 当 pass）：`0`=healthy、`3`=issue、`4`=unknown、`1`=运行/契约失败、`2`=解析/配置失败。
4. **契约文档** `docs/facet-steward-team.md` §4：值守工作流用法、退出码、现有定时任务 → duty → 岗位映射、真实轮验证记录。
5. **测试** `test/steward-duty-workflow.test.mjs`：离线段（注入 fs/exec 假件 + 假 `facet` 二进制）覆盖解析/校验/采集/选岗降级/各退出码；真实 ACP 轮为手动验证。

## 判据（负例自证）

- 遥测探针失败或心跳过期 → 结果带 `flags` / `ok:false`，不是 healthy。
- `evidence` 为空、`status` 不在枚举、`escalate` 非 null 对象、`needsUserDecision` 非布尔、答案非 JSON → 退出 1 且 `validated:false`，绝不记 healthy。
- `status=unknown` 的合规判词退出 4 且 `ok:false`。
- 未知 duty / 无合规岗位（planner+strategist 均 unavailable）→ 退出 2，不回落默认岗位。

## 不做

- 不改 `facet-work-runtime` 的 work card 执行器：把 pack+role 做成 `facet work` harness 执行器内建执行器（`input.duty` → `planDutyRun`）另立 change。
- 不开放写操作（watch.act 仍关闭），不自动清理/改并发；issue 只升级给 steward 拍板。
- 不动现有 cron 任务本身；外部 cron 的暂停/替换由主理人/用户按交接结论执行。
