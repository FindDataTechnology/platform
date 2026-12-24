# 实施轮 20261224（第二轮：2.1 留痕进提交）

## 开工先证事实（上一轮 note 的「已交付」是否在树上）

- 基线 `78373a0e43` 的树上三处字节**都在**，且已由 Tide 提交为 `b17ba23885`
  （`git log --oneline -5 -- scripts/lib/judge-fix.mjs` → `b17ba23885 tide(bl-fix-judge-fix-package-test-faces): ... 交付`）：
  `normalizeFailingPath` / `failingFilesFromLog` / `judgeFixFaces`（`scripts/lib/judge-fix.mjs:130/198/163`）、
  reader 接线（`scripts/tide-ci-reader.mjs:1180-1183`）、`fd-payments/test/judge-fix-faces.test.mjs`。
  但 `git show origin/main:scripts/lib/judge-fix.mjs | grep -c normalizeFailingPath` = 0 —— 只是**未合 main**，不是没写。
- 所以 1.1 / 1.2 / 1.3 本轮是**复核 + 补证据**，不是重写。

## 本轮唯一真缺陷并修掉（2.1）

**现象**：`writeDeliverySkipNote` 的唯一调用点在 `commitDelivery` **之后**（`scripts/tide-run-backlog.mjs:7180`），
写的是「下一轮该卡提交时带上」。丢修复的卡往往当轮就终态，lane worktree 一删，note 连同证据消失，
事后 grep 不到 —— 这正是 12-15 run 49508400227 的形态，2.1 说的是「非静默」，而当时只静默了一半。

**改动**
| 文件 | 位置 | 内容 |
|---|---|---|
| `scripts/tide-run-backlog.mjs` | `:1326-1349` | `commitDelivery` 在 `plan.files` 非空时把 note 写进 `openspec/changes/<id>/notes/delivery-skipped.md`（changeFace 本来就在范围内，`:1204-1205`），并把该文件推进 `plan.files` / `plan.pathspec`，与真交付**同一次 add/commit** |
| 同上 | `:1454` | 成功返回带 `skipNote` + `skipNoteCommitted`（落盘 ≠ 进提交，失败路径不冒充） |
| 同上 | `:7205-7221` | caller 侧：已落盘就不再写第二遍（避免同一轮两条重复时间戳块）；`task.delivery_skipped.detail.noteCommitted` 记录是否真进提交 |
| `scripts/test-tide-commit-during-merge.mjs` | `:118` | 新用例：真 git fixture 里断言提交内容 = `doc/notes.md` + `openspec/changes/demo/notes/delivery-skipped.md`、越界文件仍在工作树未提交、note 正文点名文件与 `outside_whitelist` |

**红绿对照**
- 红（改代码前，同一用例）：`res.skipNote` → `undefined`，断言 `+ undefined - 'openspec/changes/demo/notes/delivery-skipped.md'`。
- 绿（改后）：4 pass / 0 fail。

## 受影响的单文件套件（本机不跑全量，8GB）

```
$ node --test scripts/test-tide-commit-during-merge.mjs     → tests 4   pass 4   fail 0
$ node --test scripts/lib/judge-fix.test.mjs                → tests 27  pass 27  fail 0
$ node --test fd-payments/test/judge-fix-faces.test.mjs     → tests 4   pass 4   fail 0
$ node --test scripts/test-collector-gates.mjs              → tests 61  pass 61  fail 0
$ node --test scripts/test-tide-ci-reader-judge-tree.mjs    → tests 29  pass 29  fail 0
$ node --test scripts/test-unit-shard-coverage.mjs          → tests 8   pass 8   fail 0
$ node_modules/.bin/biome check scripts/tide-run-backlog.mjs scripts/test-tide-commit-during-merge.mjs
                                                            → Checked 2 files. No fixes applied. rc=0
$ node scripts/check-no-workspace-absolute.mjs              → OK — 0 new finding(s) (baseline 306)
$ openspec validate fix-judge-fix-package-test-faces --strict → valid rc=0（skip_specs INFO 照旧）
```

## 判事环（哪一环走到、哪一环没走到）

1. 工作树字节：本轮 `git status` = `M scripts/tide-run-backlog.mjs`、`M scripts/test-tide-commit-during-merge.mjs`
   （+ `openspec/changes/.../tasks.md`）。按任务书**不提交**，等 Tide gate 后提交。
2. 未合 main：`origin/main` 里本 change 的字节仍为 0，合并只走主理人。
3. 2.1 的运行时可见性只有 pump 从含本改动的树重启后才成立（接线时机，不是本机红）。

## 残余边界（如实记，不升级措辞）

- `plan.files` 为空（整卡没有一个白名单命中文件）时无法与交付同提交，note 仍只落工作树 + 事件。
- 上一轮 note 里「2.1 的 note 写入与事件在 pump 里」这条判断本轮修正为「同提交」。
