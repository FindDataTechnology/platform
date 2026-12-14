# Steward merge round — BLOCKED（续跑第 3 轮）

- 卡：`bl-fix-dispatch-log-semantics--merge`（kind=review，role=tide-steward，plan 最后一张）
- 波次：`backlog-1797030916580-txtfx0`
- 仓库 / 工作树：`/Users/chengsishi/finddata/paas-tide`（同一目录，非独立 lane worktree）
- 分支：`integrate/tide`（HEAD 所在分支）
- 基线：`1fbf6d6debae598fff784fff89d963b9318659bb`
- 运行时：homebrew `node v26.13.0`。沙箱默认 `node v20.20.2` 与 `better-sqlite3` prebuild ABI 不兼容（台账 `new Database()` 直接 SIGSEGV），本轮全程用 v26，命令才可执行。属环境，非产品。

## 结论（一句话）

**BLOCKED：`pre_existing_dirt` + `zero_commit_merge`。准入面已开、strict 已过，但工作树有 100 项未提交改动（97 项属并行会话），且 `HEAD == integrate/tide == 基线`、相对基线 0 个新提交——合并这一步没有任何提交可搬。按卡面硬规则停手：未 merge、未 push、未 archive、未 file pass。**

> 注：同目录的 `merge-blocked-2026-12-12.md` 来自另一个工作树 `paas-tide-dls2-wt`（基线 `d779b16a`），其「admit 缺三条」的结论对当前工作树已过时；本文件以当前工作树的实测为准。

## E1 — 准入读面：已开

```
$ node -v
v26.13.0
$ node scripts/tide.mjs admit --change fix-dispatch-log-semantics --json --db /Users/chengsishi/.facet/tide.db
{
  "ok": true,
  "changeId": "fix-dispatch-log-semantics",
  "missing": [],
  "evidence": {
    "implement": [{ "taskId": "bl-fix-dispatch-log-semantics--1.1", "status": "done", "gate": "pass" }],
    "review":    [{ "taskId": "bl-fix-dispatch-log-semantics--2.1", "verdict": "pass", "reasons": [] }],
    "verify":    [{ "taskId": "bl-fix-dispatch-log-semantics--3.1", "verdict": "pass", "gate": "pass", "envGatedPending": false }]
  },
  "envGatedPending": [],
  "verifySource": "verify-row",
  "nextActions": []
}
ADMIT_EXIT=0
```

不需要 own-row 例外：`missing` 为空。

## E2 — strict 校验：通过

```
$ openspec context --json   → root.path = /Users/chengsishi/finddata/paas-tide
$ openspec validate fix-dispatch-log-semantics --strict
Change 'fix-dispatch-log-semantics' is valid
ℹ [INFO] file: skip_specs is set in .openspec.yaml: change declares no spec-level behavioral changes, zero deltas accepted
VALIDATE_EXIT=0
```

## E3 — 结构性事实：这条 change 没有可合并的提交

```
$ git branch --show-current
integrate/tide
$ git rev-parse HEAD
1fbf6d6debae598fff784fff89d963b9318659bb          # == 卡面基线
$ git rev-list --count 1fbf6d6debae598fff784fff89d963b9318659bb..integrate/tide
0
```

`WT == REPO`，且 HEAD 就站在 `integrate/tide` 上。卡面第 3 步 `git merge --no-ff integrate/tide` 在数据上只会得到 `Already up to date.`：**没有提交可搬，不是被冲突挡住**。合并动作本身是一个空操作，真正有意义的收口只剩 archive。

## E4 — 实现确实已在基线（不是「没做」）

```
$ git merge-base --is-ancestor e8feecfd1 HEAD && echo YES
YES
$ git log --oneline -1 e8feecfd1
e8feecfd1 fix(tide): 派发摘要改报 change 数（dispatchingChangeCount，dls 1.1）

$ git show HEAD:scripts/tide-run-backlog.mjs | grep -n "new Set(built.map"
2378:  const planned = new Set(built.map((b) => b.taskId));
2620:  const dispatchingChangeCount = new Set(built.map((b) => b.change)).size;
2694:    const ownTaskIds = new Set(built.map((b) => b.taskId));

$ ls -la test/tide-budget-enforcement.test.mjs
-rw-r--r--@ 1 chengsishi  staff  6476 Dec 11 16:32 test/tide-budget-enforcement.test.mjs
```

1.1 的验收锚点 `new Set(built.map`（`tasks.yaml:15`、`tasks.yaml:41-42`）在 HEAD 树 `scripts/tide-run-backlog.mjs:2620` 已在位；1.1 交付提交 `e8feecfd1` 是 HEAD 的祖先。工作树里该文件与测试文件均未被修改（不在脏清单内）。

## E5 — 卡面第 2 步 clean guard：100 项脏，97 项不归本卡

```
$ git status --porcelain | wc -l
     100
$ git status --porcelain | grep -c 'fix-dispatch-log-semantics'
3
```

- 本 change 的 3 项：`openspec/changes/fix-dispatch-log-semantics/notes/verify-*.md`（未跟踪的验证笔记）。
- 其余 97 项属并行会话：` M .facet-acp-sessions.json`、` M e2e/focus-overlay.spec.js`、` M e2e/helpers.js`，`?? facet/cli/dsh-profile/`、`?? lib/scripts/`，以及约 90 个其他 change 的 `notes/verify-*.md`。

按卡面：`STOP(pre_existing_dirt): 未提交改动不是本回合的清理对象`。这些文件不在本卡白名单（`openspec/changes/fix-dispatch-log-semantics/`）内，steward 无权提交、移走或清洗；`git add -A` / `reset --hard` 属明令禁止。

## 为什么本轮仍不做 archive

1. archive 会把本 change 目录移动到 `openspec/changes/archive/`，写入点在白名单之外；本轮白名单只允许 `openspec/changes/fix-dispatch-log-semantics/`。
2. 「零提交可合」意味着 `merge` 只是形式空转，是否以「实现已在基线」为由直接 archive，属于主人裁定项（上一轮已列为选项 C，未获答复）。
3. 岗位纪律：全部合完才 archive；不越过验证岗自证完成。

## 解除条件（按顺序）

1. **清脏**：97 项外来改动由属主会话提交/收走，`git status --porcelain` 只剩本 change 自己的笔记（或为空）。
2. **裁定收口形态**（二选一）：
   - **C（archive-only）**：主人确认「本 change 无可合并增量，实现在基线」，并授权写入 `openspec/changes/archive/`；随后执行 strict → 备份 → `openspec archive` → `push origin integrate/tide`。
   - **B（换独立 worktree）**：主人批准 `git worktree add` 新建临时工作树，在干净树中重跑同一流程。
3. **push 目标已核实**：`origin` = `git@gitee.com:FindDataTechnology/fd-craw-private.git`，`origin/integrate/tide` 存在；`integrate/tide` 当前跟踪 `gitee/main`（ahead 10）。push 前需确认推到 `origin integrate/tide` 而非 `gitee/main`。

## 本回合没做的事（照实记）

- 没有 `git merge`、没有 `git push`、没有 `openspec archive`、没有 `review-state --verdict pass`。
- 没有写/改功能代码，没有 `git add`，没有动 `.git`；只新增了本笔记（白名单内）。
