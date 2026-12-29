# 2026-12-29 审核 + 验证取证（tide-proposer-sweep，pkt-005）

工作树：`workbenches/pkt-005`（sprint `sprint-1798519920380`），基线
`72ae7b53c09801e91778fb2160cd51adf8ff9b2c`。

说明：本 workbench 基线树上 `openspec/changes/tide-proposer-sweep/` 与
`scripts/tide-proposer-{gate,round}.sh` 均不在 git 树内（实现留在泵专属树未跟踪态 /
上一轮未合入分支 `96a49b99ce`）；本轮按实现轮原件恢复进本工作树，并把
`scripts/tide-launch.sh` 提案块按当前基线的 `$CODE_ROOT` 口径收敛为一行
`maint_run proposer "bash \"$CODE_ROOT/scripts/tide-proposer-round.sh\" \"$REPO\"" 7200`
（`$CODE_ROOT` = 运行时代码根，`$REPO` = 可重置泵专属树）。

## 2.1 审核：6 个 Scenario 逐条对拍

`openspec/changes/tide-proposer-sweep/specs/tide-proposer-proactivity/spec.md`
对照 `openspec/specs/tide-proposer-proactivity/spec.md`：

- 3 个旧 Scenario **原名原样保留**（逐块比较输出 `IDENTICAL` ×3）：
  `缺口存在时提案岗被拉起并点火` / `无缺口不空烧（负例）` / `单回合不超 WIP 闸`。
- 3 个新增 Scenario 各有可执行判据：

| Scenario | 最终文件 | 可执行判据（本轮已跑） |
|---|---|---|
| 缺口存在时提案岗被拉起并点火 | `scripts/tide-proposer-gate.mjs`（`proposerRoundDecision` → `run round`）、`scripts/tide-proposer-round.sh`（`run round` 分支调 `tide-run-backlog --changes tide-proposer-sweep --role proposer`） | `node --test scripts/test-proposer-gate.mjs` 正例 `run/round` + CLI 负向对照翻面 + `round.sh：run round` 断言 `--role proposer` 且不再带 `--force-redo bl-tide-proposer-sweep` |
| 无缺口不空烧（负例） | `proposerRoundDecision`（`LIVE_AXES=["gaps"]`，gaps 空 → `run:false, reason:"no_gaps"`）；`round.sh` `skip*` 分支只记 `[proposer-round] gate:` 日志 | 纯函数负例 + CLI `skip no_gaps` + `round.sh：skip no_gaps`（断言 sweep/drive/backlog 全未调） |
| 单回合不超 WIP 闸 | `scripts/tide-proposer-sweep.mjs::selectGapsFromEvents`（默认 batch=2）；`scripts/tide-proposer-round.sh` `TIDE_PROPOSER_BATCH` 默认 2 | `node --test scripts/test-proposer-sweep.mjs` 61/61（批量上限/稳定顺序/已立案跳过）+ `round.sh：run script` 断言 `--batch 2` |
| 载体只剩归档副本时退到脚本回合 | `scripts/tide-proposer-gate.mjs::carrierDirExists`（只认 live 目录，归档不算）、`round.sh` `run script` 分支（`tide-proposer-sweep.mjs` + `tide.mjs drive --first-dispatch --limit 3`） | CLI `载体只有归档副本 → run script` + `round.sh：载体缺失`（断言 sweep `--batch 2 --repo …` + drive `--first-dispatch --limit 3`，不调 backlog） |
| 退场轴非空不点火（负例） | `LIVE_AXES=["gaps"]`；depth/story/evidence 只进 `axis` 观测；`roundPlan(..., {retirePaperAxes:true})` | 纯函数「退场三轴只进观测」+ CLI「退场轴非空而 gaps 空 → skip no_gaps」 |
| 判决可复算 | `proposerRoundDecision` 纯函数（无时钟/随机）；CLI 输出单行 `<run\|skip> <mode\|reason>`；`round.sh` `log "gate: $DEC"` 原样打印 | CLI「同一台账与载体状态复跑两次，输出与上一拍日志行逐字相同」（`skip no_gaps\n` 两次 byte-equal） |

## 3.1 本机验证命令与真实输出（2026-12-29 复跑）

```
$ node --test scripts/test-proposer-gate.mjs
ℹ tests 22 / pass 22 / fail 0

$ node --test scripts/test-proposer-sweep.mjs
ℹ tests 61 / pass 61 / fail 0

$ bash -n scripts/tide-launch.sh && bash -n scripts/tide-proposer-round.sh
rc=0

$ grep -c 'maint_run proposer' scripts/tide-launch.sh
1
$ grep -n 'force-redo bl-tide-proposer-sweep' scripts/tide-launch.sh
（无匹配；旧命令行已消失）

$ openspec validate tide-proposer-sweep --strict
Change 'tide-proposer-sweep' is valid  (rc=0)

$ node_modules/.bin/biome check scripts/test-proposer-gate.mjs scripts/tide-proposer-gate.mjs
Checked 2 files in 383ms. No fixes applied.  (rc=0)

$ node scripts/check-no-workspace-absolute.mjs
check-no-workspace-absolute: OK — 0 new finding(s) (baseline 306), 52 documented exemption(s)  (rc=0)

$ node scripts/check-syntax.mjs
rc=0

$ git diff --check
rc=0
```

真实台账（只读）判决：

- PG 活台账（本机 `~/.facet/tide-pg.env`）：
  `node scripts/tide-proposer-gate.mjs --repo . --change tide-proposer-sweep --json`
  → `run:true, reason:"gaps", mode:"round", eventId:64979, axis:{gaps:2, depthGaps:0, storyGaps:0, evidenceGaps:0}, events:20`，rc=0。
- SQLite 快照（`TIDE_LEDGER_BACKEND=sqlite … --db $HOME/.facet/tide.db`）：
  → `run:false, reason:"no_gaps", mode:null, eventId:23507, axis:{gaps:0, depthGaps:11, storyGaps:10, evidenceGaps:17}`，rc=0。
- 人工逃生口对照：`TIDE_PROPOSER_FORCE=1 node scripts/tide-proposer-gate.mjs --repo . --change tide-proposer-sweep --json`
  → `run:true, reason:"forced", mode:"round"`，rc=0。

（与 1.3 取证时的差异：PG 最新事件已从 `gaps:0` 变为 `gaps:2`（`gamma`/`delta`），
闸按现行判决正确翻为 `run round`；`skip no_gaps` 分支由 SQLite 快照与单测夹具覆盖。）

## 3.1 待 land 后观察的部分（本工作树内无法观察，如实记录）

本 lane 禁止 `git push` / 合并，运行中的 launcher（release `4cd5c567`，`MODE=sprint`）
跑的仍是未合入本 change 的旧 `tide-launch.sh`；`/tmp/tide-maint.log` 无
`[proposer-round] gate:` 行（launcher 只在 `MODE=tide` 且 `TIDE_PROPOSER_ENABLED=1`
时走提案块）。因此：

- 合入 main 后的远端 CI 判官绿——需在集成落地后由 CI 观察；
- `MODE=tide` 下 launcher 下一拍的 `[proposer-round] gate:` 真机日志——需在集成落地、
  运行代码更新后由 launcher 观察。

以上两项不在本包内伪造为已观察；已写入变更摘要的 followUps/风险与对象文档
`verification` 的 `pending` 项。