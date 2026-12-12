# Merge round BLOCKED — bl-fix-dispatch-log-semantics--merge

- 卡：`bl-fix-dispatch-log-semantics--merge`（kind=review，role=tide-steward，plan 最后一张）
- 波次：`backlog-1797030916580-txtfx0`
- 仓库：`/Users/chengsishi/finddata/paas-tide-dls2-wt`，分支 `tide/dls2`
- 基线（HEAD）：`d779b16a7695a4430b2730e5cd3080b030bd64b3`
- 运行时：homebrew `node v26.13.0`（沙箱注入的 `node v20.20.2` 与 `better-sqlite3 13.2.0` 的 darwin-arm64 prebuild ABI 不兼容，`new Database(":memory:")` 直接 SIGSEGV，退出码 139；换 homebrew node 后同一命令正常。属环境，非产品。）

## 结论（一句话）

**准入门拒绝：`admit` 退出 1，missing 三条，其中两条不是本卡 ⇒ 按卡面硬规则停手，未合并、未 push、未归档、未落 pass。**

## E1 — 准入（卡面原样命令）

```
$ node scripts/tide.mjs admit --change fix-dispatch-log-semantics --db /Users/chengsishi/.facet/tide.db --json
{
  "ok": false,
  "changeId": "fix-dispatch-log-semantics",
  "missing": [
    "bl-fix-dispatch-log-semantics--1.1:gate",
    "bl-fix-dispatch-log-semantics--merge:review",
    "bl-fix-dispatch-log-semantics--3.1:verify"
  ],
  "evidence": {
    "implement": [{ "taskId": "…--1.1", "status": "ready", "gate": "unknown", "ciOnlyUnknown": true }],
    "review":    [{ "taskId": "…--2.1", "verdict": "pass" },
                  { "taskId": "…--merge", "verdict": null }],
    "verify":    [{ "taskId": "…--3.1", "verdict": null, "gate": "unknown" }]
  },
  "verifySource": "verify-row"
}
EXIT=1
```

豁免条款只覆盖「missing 仅剩本卡 `--merge:review` 一行」的情形。实际三条，另两条是 `1.1:gate` 与 `3.1:verify`，均非本卡产出 ⇒ 不适用豁免。

## E2 — 结构性事实：这条 change 没有可合并的提交

```
$ git merge-base --is-ancestor e8feecfd1 HEAD   → YES
$ git log --oneline -1 e8feecfd1
e8feecfd1 fix(tide): 派发摘要改报 change 数（dispatchingChangeCount，dls 1.1）
$ git rev-list --count e8feecfd1..HEAD
67
```

修复提交 `e8feecfd1` 已在基线 `d779b16a` 的历史里（落后 67 个提交），HEAD 自身 `scripts/tide-run-backlog.mjs:1864` 就带 `dispatchingChangeCount`。worker 分支就是 `tide/dls2`，与本卡基线同一分支 ⇒ `git merge --no-ff tide/dls2` 只会得到 "Already up to date"，没有提交可搬。合并这一步在数据上不存在，不是被冲突挡住。

## E3 — 工作树有未过审的在途改动（STOP，不清洗）

```
$ git status --porcelain
 M .facet-acp-sessions.json
 M scripts/tide-run-backlog.mjs
?? openspec/changes/fix-dispatch-log-semantics/notes/*.md   （各岗自己的笔记）
$ git diff --stat
 .facet-acp-sessions.json     |  2 +-
 scripts/tide-run-backlog.mjs | 16 +++++++++++-----
```

`scripts/tide-run-backlog.mjs` 的 `+12/−6` 是 2.1 审核之后的增量（heartbeat `pending()` 去重、摘要行追加 `/ N card(s)`），未进 review，也未提交。按卡面「another session's in-flight edits are a STOP, not a cleanup」保持原样。

## E4 — CI（唯一被 gate 点名的缺口）

```
$ gh run list --repo FindDataTechnology/platform --commit d779b16a7695… --limit 5 --json headSha,conclusion,status,databaseId
[]
RC=0
$ gh api repos/FindDataTechnology/platform/commits/d779b16a7695…
{"message":"No commit found for SHA: …","status":"422"}
```

该 sha 不在公开仓，故无 run；同仓同命令对别的 sha 有结果，不是 gh 不可达。与验证岗 `notes/verify-20261212-073759.md` 的 `BLOCKED(ci-no-run)` 同一结论。

## E5 — OpenSpec 现状（只读，未归档）

```
$ openspec context --json  → root.path = /Users/chengsishi/finddata/paas-tide-dls2-wt
$ openspec validate fix-dispatch-log-semantics --strict
Change 'fix-dispatch-log-semantics' is valid
ℹ [INFO] skip_specs is set in .openspec.yaml: zero deltas accepted
RC=0
```

校验通过，但归档是合并后的动作；合并没发生 ⇒ 不备份、不 archive。

## 本回合没做的事（照实记）

- 没有 `git merge`、没有 `git push`、没有 `openspec archive`、没有 `review-state --verdict pass`（该行保持 null，是诚实结果）。
- 没有写/改任何功能代码，没有 `git add`，没有动 `.git`。

## 解除条件

1. 把承载修复的提交推到 `FindDataTechnology/platform` 并拿到该 sha 的 `CI` 全绿（至少 `unit (shard 6/8)` 与全集收口 job 绿）。
2. 重跑 `node scripts/tide-regate.mjs bl-fix-dispatch-log-semantics--3.1 --role verifier --json`，`missing` 里不再有 `ci`；`1.1:gate` 随同一 sha 的 CI 一并转 pass。
3. 处理或明确弃用工作树那 `+12/−6` 未过审增量（要么补一次 2.1 审核并提交，要么由实施岗撤回），再重跑
   `node scripts/tide.mjs admit --change fix-dispatch-log-semantics --db /Users/chengsishi/.facet/tide.db`，退出 0 才开合并轮。
