# steward merge — BLOCKED(no-admit) · facet-work-runtime

- 卡片: `bl-facet-work-runtime--merge`（kind=review, role=tide-steward）
- 波次: `backlog-1798031295584-79kylb`
- 仓库 / worktree: `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-facet-work-runtime-wt`
- 分支: `drive/facet-work-runtime`
- 任务基线: `6579eb3a5f6837f18e29f7a55772440645d71ddd`
- 判定时间: 2026-12-23（CST）
- 结论: **BLOCKED —— 合并门（admit 读面）拒绝放行；本回合未做任何 git 合并/推送/归档，也未改台账。**

## 1. 门禁实测（第一步，不通过即停）

```
$ cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-facet-work-runtime-wt
$ node scripts/tide.mjs admit --change facet-work-runtime --json --db /Users/chengsishi/.facet/tide.db
[paths] PLATFORM_DATA_DIR and the store override are both unset; 'data' pins to
        /Users/chengsishi/finddata/paas-tide-pump-wt-drive-facet-work-runtime-wt/data
        (repo root, not cwd). Set PLATFORM_DATA_DIR to place writable state deliberately.
tide admit: change facet-work-runtime 在台账里没有任何任务行（先 dispatch，或 tide list 看已有任务）
RC=2
```

这不是「只缺本卡自己的 `bl-facet-work-runtime--merge:review` 行」——**一行都没有**，`1.1`、`1.2`、`review-verify` 与本卡行全缺。
按卡片口径，`STEWARD_ALLOW_OWN_ROW=1` 只对 own-row-only 生效；用它吞掉「整波无行」等于把例外当通道，故未使用。

## 2. 台账取证（只读，未写入）

唯一非空的台账库是 `~/.facet/tide.db`（387 MB，mtime 2026-12-23 23:53）：

```
tables: wave_ledger, wave_events, wave_reviews, task_ledger, task_claims,
        task_events, session_budget, wave_escalations, ...

select count(*) from task_ledger where change_id='facet-work-runtime';      -> 0
select count(*) from task_ledger where task_id like '%facet-work-runtime%'; -> 0 (0 rows)
select count(*) from task_ledger where task_id like '%work-runtime%';       -> 0 (0 rows)
select count(*) from wave_ledger where change_id='facet-work-runtime';      -> 0
select count(*) from wave_ledger where wave_id='backlog-1798031295584-79kylb'; -> 0 (0 rows)
select count(*) from wave_events where wave_id like '%1798031295584%';      -> 0
select count(*) from task_events where task_id like '%facet-work-runtime%'; -> 0
select count(*) from wave_reviews where task_id like '%work-runtime%';      -> 0
```

其它候选落点均不是有效台账：

```
/Users/chengsishi/.facet/tide.db                                  387043328 B  (上面查的那份)
/Users/chengsishi/finddata/paas-tide/data/tide.db                       0 B
/Users/chengsishi/.facet/backlog.db          task_ledger=0 / wave_ledger=0
/Users/chengsishi/.facet/data/task-ledger.db                            0 B
/Users/chengsishi/.facet/wave-ledger.db                                 0 B
仓库内 data/                                                   目录不存在
```

另外全盘检索 `~/.facet/dispatch`、`~/.facet/evidence` 的 JSON，既找不到波次 id `1798031295584`，也找不到
`facet-work-runtime` 字样——本波在派发侧也没留下可回放的记录。

结论：卡片里引用的「admit exit 0 / 可合 / 缺失（无）/ 证据来自 combined-judge-card」这份读数，
在当前这台机器上唯一非空的台账里无法复核。台账里该波是空的，不是「缺一段」，而是「整波未落行」。

## 3. 分支侧其实是齐的（供裁定参考，不替代门禁）

下面这些是我在**不改动任何东西**的前提下读到的：

```
$ git rev-parse HEAD                 -> 6579eb3a5f6837f18e29f7a55772440645d71ddd  (= 卡片基线)
$ git rev-list --left-right --count origin/main...HEAD  -> 5   23   (behind 5 / ahead 23)
$ git merge-base --is-ancestor 6579eb3a5f6837f18e29f7a55772440645d71ddd HEAD -> baseline is ancestor
$ openspec validate facet-work-runtime --strict      -> Change 'facet-work-runtime' is valid   rc=0
```

- `git status --porcelain`：只有 ` M .facet-acp-sessions.json`（ACL 会话文件，与本 change 无关）。
- 代码已在基线提交里、不是未提交残留：
  `facet/cli/work-commands.mjs`(16417B) / `facet/cli/work-commands.test.mjs`(38681B) /
  `packages/facet-kernel/src/work.js`(75844B) / `test/facet-work-session-executor.test.mjs`(35091B)。
- 验证岗结论文件在位：`notes/review.md:1  verdict: pass`、`notes/verify.md:1  verdict: pass`。
- change 目录 22 个文件已 tracked；`openspec/changes/` 下仍是 active（未归档）。

也就是说：**代码、strict、review/verify 产物都在，缺的只是台账里的行**。但门禁读的是台账，我不会用「我认为齐了」去顶替它。

## 4. 未执行的动作（诚实清单）

未执行，且本回合一行都没跑：

- ✗ `git fetch` / `git merge --no-ff` / `git worktree add`
- ✗ `git push origin HEAD:refs/heads/main`、✗ `git push origin drive/facet-work-runtime`
- ✗ `openspec-ensure-purpose` / `openspec archive`（不合并就不归档）
- ✗ 写台账：未 `tide dispatch`、未 `tide review-state`、未改 `~/.facet/tide.db`

工作树与 `origin/main` 均未被本回合触碰。

## 5. 解除条件（任一满足即可原样重跑合并脚本）

1. **对齐台账落点**：由派发侧确认本波真实台账路径，并把 `--db` 指向它（或把该波的行导到
   `~/.facet/tide.db`）。重跑同一段脚本即可。
2. **让该 change 在 `~/.facet/tide.db` 落行**：先 `tide dispatch` 出 `1.1`、`1.2`、`review-verify`
   三行并补齐 done/pass 证据（不得只造 done 而缺证据），使 admit 能看见四段齐备。
3. **人工裁定本卡可豁免合并门**：仅在确认「本波确实只在另一份台账里、且那边的读数就是卡片所引那份」
   之后，用 `STEWARD_ALLOW_OWN_ROW=1` 前缀重跑原命令。此路需人明确点头，不由 AI 自行启用。
4. 若裁定「台账已不可恢复、直接以分支为准合并」，需要给出显式指令（这等于放宽门禁，超出 steward 车道）。

## 6. 升级

- `esc: admit 空台账 × 派发前结论声称齐备 —— 需人工裁定台账落点（本波 backlog-1798031295584-79kylb 在
  ~/.facet/tide.db 无任何行）`，处置建议见第 5 节。
- `batches_merged = 0`；`open_escalations = 1`。
