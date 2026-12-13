# BLOCKED — 实现面在白名单外，本卡交不出实现（约束②：交付链走不到判事那一环）

- card: `bl-tide-must-fire-structural`（wave `backlog-1797073554915-g35xgs`）
- base: `b26575df092aff6b60b0037e91f0e660cb818ae6`
- branch: `drive/must-fire-stru`
- at: 2026-12-12（本轮）
- 约束: `verification-chain-must-reach-the-judge`（②）

## 事实

1. **本卡白名单只有 change 目录**（台账 `task_ledger.file_whitelist`）：
   `["openspec/changes/tide-must-fire-structural/"]`
   复跑：`node scripts/tide-run-backlog.mjs --changes tide-must-fire-structural --repo . --cwd . --db /tmp/tide-probe-mustfire.db --dry-run --no-role` + `TIDE_WHITELIST_DUMP=1`
   实施前输出：`TIDE_WHITELIST ["openspec/changes/tide-must-fire-structural/"]`

2. **本 change 的唯一实现面是 `scripts/tide-task-classify.test.mjs`**（proposal「What Changes」：
   断言改结构式 + 跳过显式化；该文件 `:102` 的 `envOnly >= 10` 在当前真实 backlog 上实测 8 而红）。

3. **交付收集器按台账行白名单提交，越界文件只记录不提交**
   （`scripts/tide-run-backlog.mjs:532` skip `outside_whitelist`；`:3038` 读台账行）。
   复跑（调真实 `planDeliveryCommit`，命令同第 1 条的运行器）：

   ```
   {"files":[],"skipped":[{"file":"scripts/tide-task-classify.test.mjs","why":"outside_whitelist"}],
    "scope":["openspec/changes/tide-must-fire-structural/"]}
   ```

   即：本轮即使写出实现，它也不会进交付 commit；而验收只有 `ticks`（tasks.md 里出现 `- [x]`，
   `scripts/tide-run-backlog.mjs:2330` 对 legacy 卡写死），勾一下就能「未做先绿」——这正是本
   change 要修的「判据判别力」反模式，不能用它给自己结账。

4. 前 4 轮 verifier 证据（`notes/verify-1797072*.md`、`verify-1797073*.md`）全部
   `acceptance: fail — ticks`，同因。

## 已做的修复（在本卡白名单内，可随本轮提交）

`proposal.md` 增 `## Impact` 列表项，显式声明 `scripts/tide-task-classify.test.mjs`。
`whitelistFor`（`scripts/tide-run-backlog.mjs:2093`）只从列表项与围栏代码块收集路径，散文不算——
原 proposal 仅在散文里提过该文件，故派生为空。修复后复跑同一命令：

```
TIDE_WHITELIST ["scripts/tide-task-classify.test.mjs","openspec/changes/tide-must-fire-structural/"]
```

（本条 notes 里凡出现运行器路径的地方都在**散文**里且已去掉围栏内的路径字面量——notes 目录也在
文档扫描面上，围栏里写运行器路径会把运行器本身也推进白名单。）

## 解除条件

1. 本轮交付 commit 落到 `drive/must-fire-stru`（含上述 proposal 修复）；
2. **重派** `tide-must-fire-structural`（`reclaimDecision` 对非 done 行返回 reclaim，会按修复后的
   文档重新派生并覆写卡片白名单）；重派后的卡白名单将包含实现文件，实施轮即可改
   `scripts/tide-task-classify.test.mjs` 并真跑 `node --test scripts/tide-task-classify.test.mjs`；
3. 建议调度岗顺手给这类代码 change 的 legacy 卡验收补一条可判真伪的判据
   （如 `command-succeeds: node --test scripts/tide-task-classify.test.mjs`）——卡定义位置见上
   复跑命令里那份运行器源码（legacy 卡的 acceptance 构造处），超出本卡白名单。

## 本轮没做的事

- 未勾 `tasks.md` 1.1（实现未交付，勾选即打勾造假）；
- 未改白名单外任何文件（persona 硬约束①）。
- 未新写 `tasks.yaml`：重派路径 (2) 已由 proposal 的 Impact 声明修好，再加一份计划契约是同一件事的
  第二真源（且会把本 change 的派发形状从 legacy 三卡换成计划分卡，属调度决定）。

## 下一轮实施清单（给重派后的实施岗，判据已在本轮量过）

文件：`scripts/tide-task-classify.test.mjs`

1. `:71` 起的 MUST FIRE 用例改名去掉写死的「27」，改结构式：
   `非空桶数 >= 2 && 总任务数 >= 10`（现测：`code=37, envOnly=8, mixed=7, total=134` →
   3 桶非空；模拟把所有 env-only change 归档：`code=37, envOnly=0, mixed=7, total=122` → 仍 2 桶
   非空；单桶负例 `nonEmpty=1` → 红）。保留逐 change 分类循环，删 `code>=3 / envOnly>=10 /
   mixed>=3` 三条配比断言。
2. 两条跳过分支（`:77`、`:82`）由 `assert.ok(true); return;` 改 `return t.skip("...")`——
   实测 `t.skip` 在 summary 报 `skipped 1`，`assert.ok(true)` 报 `pass`。
3. 复跑：`node --test scripts/tide-task-classify.test.mjs` → 19/19 pass（当前 18 pass / 1 fail）。

