# 实施轮 20261224（第三轮：复核基线合并后状态 + 重试路径去重）

## 开工先证事实（上一轮字节在合并后是否完好）

- 基线从 `78373a0e43` 前进到 `2a5341b8b8`（`Merge origin/main into drive/fix-judge-fix-package-test-faces`）。
  `git show 2a5341b8b8 --name-only` 里**没有**本 whitelist 的任何文件——合并没有覆盖本轮工作树。
- 工作树状态（未提交，按任务书不 commit，等 Tide gate）：
  - `M scripts/tide-run-backlog.mjs`（上一轮 2.1 同一次提交留痕 + 本轮的 includes 去重）
  - `M scripts/test-tide-commit-during-merge.mjs`（上一轮 2.1 用例 + 本轮重试用例）
  - `M openspec/changes/fix-judge-fix-package-test-faces/tasks.md`
  - `?? openspec/changes/fix-judge-fix-package-test-faces/notes/verify-20261224-implementer-round2.md`
  - `?? verify-20261224-implementer-round3.md`（本文件）
  - 另有 `.facet-acp-sessions.json`、`openspec/changes/ops-controlplane-not-single-point/notes/`
    是别的会话的，**不在 whitelist、不动**。
- 1.1/1.2/1.3 的字节在 HEAD（`b17ba23885 tide(bl-fix-judge-fix-package-test-faces): 交付`）：
  `scripts/lib/judge-fix.mjs` 有 `normalizeFailingPath` / `judgeFixFaces` / `failingFilesFromLog`，
  `fd-payments/test/judge-fix-faces.test.mjs` 在 HEAD，且已被 `unit-shard.mjs` 纳管
  （`--list-runnable` 列出 `fd-payments/test/judge-fix-faces.test.mjs`）。

## 本轮改动（一处小缺陷 + 一条真 git fixture 用例）

| 文件 | 位置 | 内容 |
|---|---|---|
| `scripts/tide-run-backlog.mjs` | `:1354-1362` | `commitDelivery` 写 note 后只在 `!plan.files.includes(note.path)` 时才 push 进 `plan.files`/`plan.pathspec` |
| `scripts/test-tide-commit-during-merge.mjs` | `:151-184` | 新用例「重试交付：上一轮已落盘的 note 不重复记入 files」 |

**缺陷**：上一轮 note 落了盘但提交被拒（repo gate / git 失败）时，note 是未跟踪文件留在工作树；
下一轮 `planDeliveryCommit` 按 changeFace **已**把它收进 `plan.files`，`commitDelivery` 又
无条件 push 同一路径 → `res.files` 里同一路径两份、commit body 的 `files:` 数虚高。

**红绿对照**
- 红（改动前探针，同一 fixture：note 已在工作树 + `fd-payments/test/lost.test.mjs` 越界）：
  `committed true res.files ["doc/notes.md","openspec/changes/demo/notes/delivery-skipped.md","openspec/changes/demo/notes/delivery-skipped.md"]`
  → note 路径计数 2。
- 绿（改动后）：`res.files` 计数 1；`node --test scripts/test-tide-commit-during-merge.mjs` → 5 pass / 0 fail。

## 受影响的单文件套件（本机不跑全量，8GB）

```
$ node --test scripts/lib/judge-fix.test.mjs                → tests 27  pass 27  fail 0
$ node --test fd-payments/test/judge-fix-faces.test.mjs     → tests 4   pass 4   fail 0
$ node --test scripts/test-tide-commit-during-merge.mjs     → tests 5   pass 5   fail 0
$ node --test scripts/test-collector-gates.mjs              → tests 61  pass 61  fail 0
$ node --test scripts/test-tide-ci-reader-judge-tree.mjs    → tests 29  pass 29  fail 0
$ node --test scripts/test-unit-shard-coverage.mjs          → tests 8   pass 8   fail 0
$ node --test scripts/test-ws-reconnect.mjs                 → tests 6   pass 6   fail 0
$ node --test fd-payments/test/credential-boundary.test.mjs → tests 8   pass 8   fail 0
$ node scripts/check-no-workspace-absolute.mjs              → OK — 0 new finding(s) (baseline 306), 27 exemption(s)
$ biome check scripts/tide-run-backlog.mjs scripts/test-tide-commit-during-merge.mjs → rc=0
$ openspec validate fix-judge-fix-package-test-faces --strict → Change is valid，rc=0
  （INFO: skip_specs set in .openspec.yaml，zero deltas accepted，照旧）
```

## 判事环

1. 工作树字节：在（见上）。
2. 未合 main：合并只走主理人；本轮不 commit、不 push、不合并。
3. 生产可见性仍待 pump 从含本改动的树重启后成立（接线时机，不是本机红）。