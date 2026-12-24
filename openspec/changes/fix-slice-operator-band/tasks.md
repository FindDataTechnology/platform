# 任务：fix-slice-operator-band

> 机读输入是 `tasks.yaml`；本文件是人读投影。白名单：`scripts/tide-drive.mjs`、`scripts/test-tide-drive.mjs`、本 change 目录。

## 1. 实现

- [x] 1.1 `sliceRound` 给 operator band 留名额：`rescues` 之后、`rework` 之前，取 `priority >= operatorPriorityFloor()` 且非 rescue 的项，最多 `min(数量, cap)` 个；余下名额按原 `reworkShare` 规则分配，band-0 非空时 rework 至少保留 1 个；band-0 为空时结果与今天逐字节一致。被挤掉的 band-0 项进 `capacityDeferred`，原因 `operator_band_out_of_slots`。**verify**：`grep -q "operator band 名额" scripts/test-tide-drive.mjs && node --test scripts/test-tide-drive.mjs`（今天必红），且新增两例覆盖"越过后 rework"与"band 为空时不变"。
  - 验证（2026-12-24）：`grep -q "operator band 名额" scripts/test-tide-drive.mjs && node --test scripts/test-tide-drive.mjs` → rc=0，`ℹ tests 67 / ℹ pass 67 / ℹ fail 0`；单独 `--test-name-pattern="operator band 名额"` → 5 pass / 0 fail。新增测试已在车道内（`node --test scripts/test-unit-shard-coverage.mjs` → 8 pass，`scripts/test-*.mjs` 本就在 `UNIT_DIRS`）。
  - 红对照（实跑，非推演）：把 `scripts/tide-drive.mjs` 临时换回基线 `git show HEAD:scripts/tide-drive.mjs`（备份 md5 0c802dfa684a2d0d4320f7b12a917749，跑完原样还原、md5 一致）后，同一组测试 **3 ✖ / 1 ✔**——`priority=200 越过 rework`、`吃满给 rework 让 1 个`、`plan-gap 仍压过 band-0` 三例红；只有「band-0 为空则逐字节不变」的负例在旧代码上也绿（这正是它该有的性质，说明判据有区分力而不是全绿噪音）。第 5 例（band-0 内已含 rework 时不再额外让名额）单独对旧代码同样红（1 ✖ / 0 ✔）。
  - 红对照具体差异：test1 夹具（op-urgent priority=200 / rw-a / rw-b / pl-c，limit 3）旧代码给出 `rw-a, rw-b, op-urgent`（opIdx=2 > firstRework=0），新代码 `op-urgent, rw-a, pl-c`（opIdx=0 < firstRework=1）。
  - 落点：`scripts/tide-drive.mjs:1335-1395`（band0 / tail / `coversRework` 让位 / `operator_band_out_of_slots`，band0 在 1347、具名文案在 1387）；`scripts/test-tide-drive.mjs:718-806`（首轮 5 例）。
  - 补强（2026-12-24 续跑，基线已含首轮实现，本轮补边界例）：`scripts/test-tide-drive.mjs:808-856` 新增 3 例——①`reworkShare=0` 时 band-0 非空仍给 rework 保底 1 个（顺序 band-0 → rework）；②band-0 小于 cap 时余下名额照旧按 `reworkShare` 下限保护分配（`op, rw-a, rw-b, pl-c`）；③band-0 溢出且无 rework 时吃满 cap，溢出项具名 `operator_band_out_of_slots`，普通 deferred 文案仍为 `no free slot this round` 且名额守恒。
  - 补强验证：`grep -q "operator band 名额" scripts/test-tide-drive.mjs && node --test scripts/test-tide-drive.mjs` → rc=0，`ℹ tests 70 / ℹ pass 70 / ℹ fail 0`；`--test-name-pattern="operator band 名额"` → 8 pass / 0 fail。
  - 补强红对照（实跑，非推演）：在 `/tmp` 副本里把 `scripts/tide-drive.mjs` 换成前修复版 `git show 849623c7f6:scripts/tide-drive.mjs`（工作树零改动，跑完删副本），只跑这 3 例 → **3 ✖ / 0 ✔**：①旧码 `['op-urgent|pool']`（rework 被 share=0 饿死）；②旧码 `['rw-a|rework','rw-b|rework','op-urgent|pool','pl-c|pool']`（band-0 排第 3）；③旧码 `op-d` 的 reason 为 `no free slot this round (ranked beyond top 3...)`（无具名原因）。当前码 3 例全绿。
  - 边界补强（2026-12-24 再续跑）：`scripts/test-tide-drive.mjs:858-891` 新增 2 例——①`limit=1` 时 band-0 与 rework 下限保护冲突：rework 保底占唯一名额，band-0 具名 `operator_band_out_of_slots` 且保留 mode/priority 形状；②`priority=99`（floor=100 差 1）不进 band-0，分配与改动前逐项一致（负例钉 floor 边界）。验证：`grep -q "operator band 名额" scripts/test-tide-drive.mjs && node --test scripts/test-tide-drive.mjs` → rc=0，`ℹ tests 72 / ℹ pass 72 / ℹ fail 0`；`--test-name-pattern="只剩 1 个名额|低于 floor"` 对前修复版 `849623c7f6`（/tmp 符号链接叠加，工作树零改动）→ 1 ✖ / 1 ✔（①红于旧码无具名原因；②旧码也绿符合负例性质）；`node --test scripts/test-unit-shard-coverage.mjs` → 8 pass / 0 fail。
  - 合 main 后复验（2026-12-24，基线 `2f02cc912b`，合并 origin/main 之后）：白名单三文件相对 `origin/main` 的 diff 完整保留（`scripts/tide-drive.mjs` +54/-11，`scripts/test-tide-drive.mjs` +175）；`grep -q "operator band 名额" scripts/test-tide-drive.mjs && node --test scripts/test-tide-drive.mjs` → rc=0，`ℹ tests 72 / ℹ pass 72 / ℹ fail 0`；`--test-name-pattern="operator band 名额"` → 10 pass / 0 fail；`node --test scripts/test-unit-shard-coverage.mjs` → 8 pass / 0 fail。本轮无新代码改动（实现已在分支提交 `2f9f2911f6`/`40cd75737d` 内），仅登记复验。
  - 复验（2026-12-24，基线 `ab0a8aa381`，卡片 `bl-fix-slice-operator-band--1.1`）：白名单两文件相对基线无未提交 diff（实现已在 `ab0a8aa381` 内）；`grep -q "operator band 名额" scripts/test-tide-drive.mjs && node --test scripts/test-tide-drive.mjs` → rc=0，`ℹ tests 72 / ℹ pass 72 / ℹ fail 0`；`node --test scripts/test-tide-drive.mjs` → rc=0，72 pass / 0 fail。本轮无代码改动，仅登记复验。
  - 复验（2026-12-24，基线 `085bf62f3a`，卡片 `bl-fix-slice-operator-band--1.1`）：白名单三文件相对基线无未提交 diff（实现已在 `085bf62f3a` 内）；验收两条命令均 rc=0——`grep -q "operator band 名额" scripts/test-tide-drive.mjs && node --test scripts/test-tide-drive.mjs` → `ℹ tests 72 / ℹ pass 72 / ℹ fail 0`，`node --test scripts/test-tide-drive.mjs` → 72 pass / 0 fail；`--test-name-pattern="operator band 名额"` → 10 pass / 0 fail；`node --test scripts/test-unit-shard-coverage.mjs` → rc=0。本轮无代码改动，仅登记复验。
  - 复验（2026-12-24，基线 `0605a4cddb`，卡片 `bl-fix-slice-operator-band--1.1`）：白名单两文件相对基线无未提交 diff（实现已随 `17d914eb83` 在基线内）；验收两条命令均 rc=0——`grep -q "operator band 名额" scripts/test-tide-drive.mjs && node --test scripts/test-tide-drive.mjs` → `ℹ tests 72 / ℹ pass 72 / ℹ fail 0`，`node --test scripts/test-tide-drive.mjs` → 72 pass / 0 fail；`--test-name-pattern="operator band 名额"` → 10 pass / 0 fail；`node --test scripts/test-unit-shard-coverage.mjs` → 8 pass / 0 fail。本轮无代码改动，仅登记复验。
## 2. 复核

- [ ] 2.1 复核真实排序：`tide drive --dry-run --json` 里 `priority=200` 的 pool change 排在 rescue 之后、rework 之前（用 `TIDE_SESSION_MAX_LIVE` 只读放宽复跑，不改机器配置）。**verify**：`node scripts/tide.mjs drive --dry-run --json` 的 `planned[]` 中该 change 的索引 < 任一 `mode:"rework"` 项。

## 注意

- 不允许直接把 band-0 塞到 `rescues` 前面：plan-gap 救火仍是最优先，顺序是 `rescue → operator band → rework → 其余`。
- `reworkShare` 的下限保护不许删，否则就是换一个方向饿死 rework。
- 与 `fix-drive-plan-priority` 有文件重叠（同一 `sliceRound` 上游），先落那张再落本张。
