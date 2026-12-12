# 设计：tide-worker-commit-discipline —— 交付物必须落成 commit

## 裁决（tasks.md 1.1）

**选 A：collector 自动提交。** `tide-run-backlog` 在 gate pass 且 worktree 仍有未提交
变更时，由脚本自己 `git add`（白名单内）→ `git commit`，subject 为
`tide(<taskId>): <changeId> 交付`。worker 侧纪律不变（prompt 仍写 "Do NOT git commit"），
改的只是「谁把交付落进分支」。

### 为什么不是 B（prompt 强制）

B 把正确性押在模型遵守上。2026-12-12 b7 的 jobseeker Wave A 已经证伪：同一份 prompt
里 scope lock 写着「完成前必须 commit、只 add 白名单文件」，worker（hc-architect）
**两轮都没 commit**，最后是操作员三次代提交（`295d77b` / `0955c12` / `bbfb156` 一并）。
一个每轮都要靠模型自觉的约束，在 gate 上不留任何痕迹——失败时和成功长得一模一样。
prompt 该说的话还是要说（见「附带改动」），但它不能是唯一保证。

### 为什么不是 C（gate 增 `deliverable-committed` 判据）

C 让「worktree 有改动但 HEAD == baseSha」直接红。它清晰，但把补 commit 的负担**仍留在
worker 侧**：红掉的卡依然没有 commit，多出来的只是一次重派。而且它会把 `TIDE_GATE_CHECKS`
从四项变成五项，`assertMergeAllowed` / `completeTask` / 收编准入的「四项全 pass」定义
全部要跟着动——为一个「本该由 collector 顺手做完」的动作付一次全局判据迁移的价格。
gate 判的是「交付是否可信」，不是「交付是否已被某个人提交」；后者是编排责任。

### 为什么 A 不会变成「更坏的形态」

提案里点名的失败面是：自动提交把 worker 的越界文件一并带进 commit。那比不提交更坏——
它把「谁改了不该改的东西」洗成一条合法交付，收编者与审计都看不见了。所以 A 的实现
带三条纪律（`scripts/tide-run-backlog.mjs` 的 `planDeliveryCommit` / `commitDelivery`）：

1. **白名单过滤先于提交。** 用 gate 的同一把尺子（`server/tide-convergence.js` 的
   `fileInWhitelist`，支持目录/子树范围）先筛，筛不中的**绝不 add**，并逐条把原因写进
   日志与 commit body（`outside_whitelist`）。
2. **基线脏不算本卡交付。** 开跑前就脏的文件（并行会话的在途改动）不进 commit
   （`pre_existing_dirt`）。这也是本仓「并行会话常见、提交只 add 自己文件」的既有纪律。
3. **只 commit 点名的路径。** `git add -A -- <pathspec>` + `git commit -- <pathspec>`：
   同一 worktree 里另一个会话 `git add` 过的文件不会被本卡顺手带走（`git commit` 默认
   会提交整个 index，这是真实的串味风险）。改名时 pathspec 带原路径，否则 commit 里
   留的是一份「副本」而不是「改名」；原路径在范围外则整条不动。

补充规则：

- **change 自己的目录恒在范围内**（`openspec/changes/<id>/`）。tasks.md 的勾选就是
  legacy 卡的 acceptance（`- [x]`），勾了不提交，worktree 一删就退回未勾——这也正是
  `whitelistFor` 把该目录追加进派生范围的既有约定。
- **collector 自己的脚手架**（`.facet*` / `.e2e-store*` / `node_modules`）永不进 commit。
- **`env_gated_pending` 也提交。** 它不是 pass（环境门尾巴没验），但四项判据全 pass、
  codeable 已验——那份工作真实存在，不落 commit 就是 b7 的丢交付形态。`block` /
  `unknown` 一律不提交：失败或未判的交付不该被 commit 洗成「已完成」。
- **署名**：`tide-collector <tide-collector@local>`，并 `-c commit.gpgsign=false
  --no-verify`——本机可能开了全局签名或 hook，签名/hook 失败会把「提交」变成「没提交」。
- **detached HEAD 拒提交。** 不挂在任何分支上的 commit 等于又丢了一次交付（只是丢得
  更隐蔽）：宁可大声报「没提交」，也不造一个收编者拿不到的提交。
- **回滚开关**：`--auto-commit off` 或 `TIDE_AUTOCOMMIT=off`。A 的失败面要能一句话关掉，
  而不是回滚整条 wave。

## 对 merge-steward 收编流程的影响

1. **收编者拿到的是分支上的 commit，不再是脏 worktree。** 收编回合的
   `git -C <worktree> status --porcelain` 现在应当**干净**；还有脏文件说明它们是被
   纪律挡下的（越界/基线），那是「先问」的信号，不是「清一下」的对象。
2. **steward 不再需要代提交。** 原有「worker 不 commit，收编者 `git add -A && commit`」
   这一步消失；`git merge --no-ff <worker-branch>` 即可。`stewardPromptFor` 里
   "Do NOT `git add -A`" 的告诫因此从「防串味」升级为「本流程已不需要任何手工 add」。
3. **越界文件成为显式证据。** 每个被挡下的文件都会以 `<path>(<why>)` 出现在 stderr 与
   commit body 的 `skipped:` 行里。收编者据此判断「这个 change 是不是真的需要它」——
   需要就改 change 的声明面重派，而不是把它补进 commit。
4. **可追溯性**：subject `tide(<taskId>): <changeId> 交付` 把 commit 追到卡与 wave；
   commit body 记 gate verdict 与文件数。
5. **不动 merge 准入**：gate 判据仍是四项（C 被否），`assertMergeAllowed` /
   `gateEvidenceComplete` 逐字节不变；A 只是让 gate 通过之后的交付**不再悬空**。

## 实现与验收

- 实现：`scripts/tide-run-backlog.mjs`（`parsePorcelainZ` / `readDirtyEntries` /
  `planDeliveryCommit` / `shouldCommitDelivery` / `commitDelivery` + 派发循环里的调用点；
  基线在 worker 动手之前取样）。
- 验收：`openspec/changes/tide-worker-commit-discipline/verify/auto-commit.test.mjs`
  （14 条：纯规划 8 / 真 git 5 / 真 CLI 端到端 1）。红绿对照：
  `TIDE_AUTOCOMMIT=off` 时那条真 CLI 用例必须红。
- 不改 `server/tide-gate.js`：C 被否，gate 的判据与词汇表保持原样。
