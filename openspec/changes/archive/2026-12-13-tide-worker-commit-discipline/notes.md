# Notes：b7 jobseeker Wave A 的三条事实链（回归背景）

本 change 的判据不是设计推演，而是 2026-12-12 b7 的 jobseeker Wave A 上实测到的三条
事实链。它们记录在 b7 的 jobseeker 仓（那三次提交不在本仓，`git log 295d77b` 在本仓
解析不到，属预期），本文件把「发生了什么」固定下来，供后来者对照：

1. **`295d77b` —— worker 第一轮：只改 worktree 文件，不 commit。**
   worker 是 hc-architect（doubao ACP）。它的 turn 正常返回，worktree 上文件确实变了，
   收敛判据据此判 `deliverable_observed`，gate 通过——但**分支上的 HEAD 没有动**。
   也就是说：gate 的绿完全不能证明「交付进了分支」。
2. **`0955c12` —— worker 第二轮：同样不 commit。** 同一张卡重派之后形态复现，
   说明这不是「偶发忘了一次」，而是「prompt 里的 commit 要求不构成约束」。
3. **`bbfb156` —— b7（操作员）第三次代 worker 提交（三次一并）。**
   收编者只能手工 `git add` + `git commit`：补谁的、署什么名、范围怎么裁，全靠人。
   而这一步一旦漏掉，worktree 一删交付就没了——**gate 仍然是绿的**。

## 这三条链推出的机制缺陷

- tide 的收敛判据只数 worktree 文件变更（`probeDeliverable` 的 `deliverable_observed`），
  **「谁 commit」在 gate 上无差别**：`HEAD == baseSha` 与 `HEAD != baseSha` 可以拿到
  同一个 verdict。
- 于是「gate pass」与「交付完成」之间有一个空档：pass 只保证「worktree 里出现过白名单
  内的改动」，不保证这些改动在**任何分支**上。

## 回归判据（本 change 落地后应成立）

- worker 只改文件不 commit → gate pass 后 worktree 的 HEAD 比 base 多一个 commit，
  subject = `tide(<taskId>): <changeId> 交付`；
- 该 commit 只含卡片 `fileWhitelist` 内的文件（+ change 自己的目录）；
- 越界文件既不在 commit 里，也仍留在 worktree，并以 `<path>(outside_whitelist)` 显式记录；
- 开跑前就脏的文件（并行会话在途改动）不进该 commit。

证据：`openspec/changes/tide-worker-commit-discipline/verify/auto-commit.test.mjs`
（`node --test` 12/12；`TIDE_AUTOCOMMIT=off` 时真 CLI 那条转红——即 b7 的形态）。
