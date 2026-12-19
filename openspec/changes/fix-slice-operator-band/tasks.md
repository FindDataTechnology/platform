# 任务：fix-slice-operator-band

> 机读输入是 `tasks.yaml`；本文件是人读投影。白名单：`scripts/tide-drive.mjs`、`scripts/test-tide-drive.mjs`、本 change 目录。

## 1. 实现 + 复核

- [ ] 1.1 `sliceRound` 给 operator band 留名额：`rescues` 之后、`rework` 之前，取 `priority >= operatorPriorityFloor()` 且非 rescue 的项，最多 `min(数量, cap)` 个；余下名额按原 `reworkShare` 规则分配，band-0 非空时 rework 至少保留 1 个；band-0 为空时结果与今天逐字节一致。被挤掉的 band-0 项进 `capacityDeferred`，原因 `operator_band_out_of_slots`。**verify**：`grep -q "operator band 名额" scripts/test-tide-drive.mjs && node --test scripts/test-tide-drive.mjs`（今天必红），且新增两例覆盖"越过后 rework"与"band 为空时不变"。
- [ ] 2.1 复核真实排序：`tide drive --dry-run --json` 里 `priority=200` 的 pool change 排在 rescue 之后、rework 之前（用 `TIDE_SESSION_MAX_LIVE` 只读放宽复跑，不改机器配置）。**verify**：`node scripts/tide.mjs drive --dry-run --json` 的 `planned[]` 中该 change 的索引 < 任一 `mode:"rework"` 项。

## 注意

- 不允许直接把 band-0 塞到 `rescues` 前面：plan-gap 救火仍是最优先，顺序是 `rescue → operator band → rework → 其余`。
- `reworkShare` 的下限保护不许删，否则就是换一个方向饿死 rework。
- 与 `fix-drive-plan-priority` 有文件重叠（同一 `sliceRound` 上游），先落那张再落本张。
