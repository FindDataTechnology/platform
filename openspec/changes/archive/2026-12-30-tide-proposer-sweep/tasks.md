# 任务：tide-proposer-sweep

> 本 change 是提案产线的机制面载体（前代同名载体 2026-12-15 归档）。本轮的活儿：
> 把 launcher 的「每 2h 无条件点火一个没有目录的 change」换成可复算的隔拍判决。
> 实现轮取证（2026-12-26，基线 gitee main `917731bbc9`）见 `notes/round-20261226-impl.md`；
> 提案轮原始取证见 `notes/round-20261221.md`。

- [x] 1.1 闸模块：`scripts/tide-proposer-gate.mjs`（纯函数 `proposerRoundDecision` +
      只读台账 CLI + `TIDE_PROPOSER_FORCE=1` 环境逃生口）+ `scripts/test-proposer-gate.mjs`
      验证：`node --test scripts/test-proposer-gate.mjs` → `tests 17 / pass 17 / fail 0`
      （duration_ms 830.53）；负向对照在同一夹具里把 `gaps: []` 改成 `["bench"]`，
      判决从 `skip no_gaps` 翻成 `run round`（`scripts/test-proposer-gate.mjs:123` / `:139`）。

- [x] 1.2 回合入口与 launcher 接线：`scripts/tide-proposer-round.sh`（闸 → 回合 → 点火）
      + `scripts/tide-launch.sh:311` 提案块改为
      `maint_run proposer "bash \"$REPO/scripts/tide-proposer-round.sh\" \"$REPO\"" 7200`
      验证：`bash -n scripts/tide-launch.sh && bash -n scripts/tide-proposer-round.sh` → rc=0；
      `grep -c 'maint_run proposer' scripts/tide-launch.sh` → `1`；夹具台账（`gaps: []` +
      `depthGaps:[{domain:"bench"}]`）跑入口 → 输出
      `[proposer-round] gate: skip no_gaps` +
      `[proposer-round] round skipped — gate: skip no_gaps（无缺蓝图领域即不空烧）`，rc=0，无派发。

- [x] 1.3 真实台账判决取证（只读，不改一行）
      验证：PG 活台账 `node scripts/tide-proposer-gate.mjs --repo . --change tide-proposer-sweep --json`
      → `run:false, reason:"no_gaps", eventId:63571, axis:{gaps:0, depthGaps:10, storyGaps:10, evidenceGaps:28}`；
      SQLite 快照 `TIDE_LEDGER_BACKEND=sqlite … --db ~/.facet/tide.db --json`
      → 同判决 `eventId:23507, axis:{gaps:0, depthGaps:11, storyGaps:10, evidenceGaps:17}`；
      对照 `TIDE_PROPOSER_FORCE=1 node scripts/tide-proposer-gate.mjs --repo . --change tide-proposer-sweep`
      → `run round`（载体 live）。即：真实世界此刻就不该起回合
      （规格 `tide-proposer-proactivity` 的「gaps 空则不启动」那条）。

- [x] 2.1 审核：逐条对拍 `specs/tide-proposer-proactivity/spec.md` 的 6 个 Scenario 与最终文件
      （3 个旧 Scenario 原名原样保留；新增 3 个各带可执行判据）。
      验证：2026-12-29 复核对拍表与证据见 `notes/20261229-review-verify.md`
      （沿用并复核 `notes/20261228-review.md`）；
      旧 3 条逐块字面 IDENTICAL（3/3）；新增 3 条判据由 `node --test scripts/test-proposer-gate.mjs`
      22/22 pass 覆盖；`tide-proposer-round.sh` 的 `TIDE_PROPOSER_BATCH` 默认值 2 对齐 WIP 闸；
      `openspec validate tide-proposer-sweep --strict` → valid（rc=0）。

- [x] 3.1 验证：本机判官全绿 + 真台账 gate 判决（原口径的「CI 判官绿 + 真机一拍」中，
      远端 CI 与 `MODE=tide` 下 launcher 下一拍 `[proposer-round] gate:` 日志需合入 main 后观察，
      本 lane 禁 push/merge 无法在树内观察，见 `notes/20261229-review-verify.md` 末节）。
      本轮复跑（2026-12-29）：gate 22/22、sweep 61/61、`bash -n` rc=0、
      `grep -c 'maint_run proposer'`=1、`openspec strict` valid、biome rc=0、
      `check-no-workspace-absolute` 0 new、`check-syntax` rc=0、`git diff --check` rc=0；
      真实台账 gate：PG 活台账 id=64979（gaps=2 `["gamma","delta"]`）→ `run round` rc=0；
      SQLite 快照 id=23507（gaps=0）→ `skip no_gaps` rc=0；`TIDE_PROPOSER_FORCE=1` → `run round` rc=0。
      launcher 提案块在当前基线（`$CODE_ROOT` 运行时代码根）为
      `maint_run proposer "bash \"$CODE_ROOT/scripts/tide-proposer-round.sh\" \"$REPO\"" 7200`，
      旧 `--force-redo bl-tide-proposer-sweep` 命令行已消失。