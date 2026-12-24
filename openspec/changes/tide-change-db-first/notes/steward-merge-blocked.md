# steward merge — BLOCKED（第 2 轮实测，非计划）

- 卡：`bl-tide-change-db-first--merge`（kind=review, role=tide-steward）
- 波次：`backlog-1797996307885-wsrus8`
- 仓库 / 工作树：`/Users/chengsishi/finddata/paas-tide-pump-wt-drive-change-db-first-wt`
- 分支：`drive/change-db-first`，HEAD `f70c13db64`（= 卡片声明的基线，分支无新增提交）
- 实测时间：2026-12-24 01:1x（Asia/Shanghai）

## 1. 门禁读数（admit read-face，两次都拒）

命令 A（卡片脚本口径，带 --db）：

```
node scripts/tide.mjs admit --change tide-change-db-first --json --db /Users/chengsishi/.facet/tide.db
```

真实输出：

```
[paths] PLATFORM_DATA_DIR and the store override are both unset; 'data' pins to /Users/chengsishi/finddata/paas-tide-pump-wt-drive-change-db-first-wt/data (repo root, not cwd). Set PLATFORM_DATA_DIR to place writable state deliberately.
tide admit: change tide-change-db-first 在台账里没有任何任务行（先 dispatch，或 tide list 看已有任务）
STOP(no-admit) → exit 4
```

命令 B（不带 --db，即 runner 预派发口径）：

```
node scripts/tide.mjs admit --change tide-change-db-first --json
→ tide admit: change tide-change-db-first 在台账里没有任何任务行（先 dispatch，或 tide list 看已有任务）
→ RC=2
```

## 2. 台账落点排查（这是阻塞根因，不是卡片本身）

在本机把可能的台账逐个开箱，`tide-change-db-first` 的行数全为 0：

| 候选台账 | 大小 / mtime | `task_ledger` 命中该 change | 该波次命中 |
|---|---|---|---|
| `/Users/chengsishi/.facet/tide.db` | 387 MB, 2026-12-24 01:04 | 0（`where task_id like '%change-db-first%'`） | 0（`wave_ledger` 最新 wave 为 `backlog-1797846958860-4bbl0o`） |
| `/Users/chengsishi/.facet/backlog.db` | 176 KB, 2026-12-20 21:23 | 0 | `wave_ledger` 空 |
| `/Users/chengsishi/.facet/data/task-ledger.db` | 0 字节, 2026-12-16 | 0（空库） | — |
| `/Users/chengsishi/.facet/wave-ledger.db` | 0 字节, 2026-12-22 | 0（空库） | — |
| `<repo>/data/` | **不存在** | — | admit 默认目录就是这里 |

补充实测：

- `sqlite3 ~/.facet/tide.db "select count(*) from task_ledger where task_id like '%change-db-first%'"` → `0`
- `sqlite3 ~/.facet/tide.db "select count(*) from wave_ledger where wave_id like '%1797996307885%'"` → `0`（空结果集）
- `sqlite3 ~/.facet/tide.db "select count(*) from task_events where detail like '%1797996307885%'"` → 空结果集
- `sqlite3 ~/.facet/tide.db "select count(*) from wave_events where detail like '%1797996307885%' or wave_id like '%1797996307885%'"` → 空结果集
- 该波次字符串只在 `tide.db` 的原始字节里出现过一次（`grep -a` 命中），但任何表都查不到对应行 → 属已删除/游离页，不是活台账行。
- 派发侧确有本卡的 claim：`~/.facet/dispatch/pull-claims/steward%7Ctide-change-db-first` = `{"slot":"slot-p92681-14","at":1798045856469,"pid":93432}`，说明派发发生在这条 pump 上，但台账写入没落到上述任何库。
- 评测报告可正常读库，且 12-23 / 12-24 完成数均为 0，与「没有任何行」一致：
  `node scripts/tide-eval-report.mjs --days 7 --cohort` 输出含 `2026-12-24 0 0 – – – – – 0 – 0 – – 0 – 0`。

## 3. git 侧现状（未合并，未被本回合改动）

```
git rev-parse --abbrev-ref HEAD           → drive/change-db-first
git rev-parse --short HEAD                → f70c13db64      （= 基线，分支 0 新提交）
git status --porcelain                    → " M .facet-acp-sessions.json"（唯一脏文件）
git rev-list --left-right --count origin/main...drive/change-db-first → 39  1
git merge-base --is-ancestor drive/change-db-first origin/main → MERGED=no
ls -d openspec/changes/tide-change-db-first   → 存在（仍在途）
ls -d openspec/changes/archive/*tide-change-db-first* → 不存在
```

结论：合并、validate、archive、review-state 全部**未执行**，也没有伪造任何一步。本回合只写了本文件。

## 4. BLOCKED 与解除条件

BLOCKED 原因：`admit` 在此机器的任何台账里都读不到本 change 的任务行，门禁无法开；按卡片纪律「gate refused 就结束回合」，不能开合并。

解除条件（任一即可，均由调度侧/操作员完成，非本卡可自解）：

1. 让派发把本卡的 `implement 1.1/1.2/1.3`、`review-verify`、`merge` 行真正写进同一个台账库，并用同一 `--db`（或同一 `PLATFORM_DATA_DIR`）跑 admit 得到 exit 0；
2. 或明确 `/Users/chengsishi/.facet/tide.db` 就是唯一活台账，并证明该波次 `backlog-1797996307885-wsrus8` 可在其中查询到——目前它不在；
3. 台账对齐后重派本卡：admit 过门后脚本会自行走 3/8 merge → validate/archive → post-merge admit → file `bl-tide-change-db-first--merge`。

另外需要操作员知会的一条事实：本分支相对 `origin/main` 是 `39 落后 / 1 领先`，且领先的那 1 个提交就是基线本身（分支无新增实现提交）。台账对齐后，合并这一步仍需人确认「按 39 落后的分叉做 --no-ff」是否是期望动作，否则会一并把基线之后的 main 历史差异卷进来。

## 5. eval delta（本回合无可观测合并效应）

```
eval delta:
done_cards_aligned: 10（近 7 天合计，done_cards 115）→ 10（未变；本回合 0 次合并）
gate_pass_code: 95.9%（近 7 天 141/147）→ 95.9%（未变）
slot_hours_per_card: 7.84 h/卡（近 7 天均值）→ 7.84 h/卡（未变）
replay: n/a（未进入合并阶段，replay 未执行）
```

取数命令（只读）：`node scripts/tide-eval-delta-lines.mjs`、`node scripts/tide-eval-report.mjs --days 7 --cohort`。
