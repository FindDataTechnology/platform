# Design: tide-ci-ancestry-resolve

## D1 为什么在 gate 侧而不是 reader 侧补

gate 是判据的唯一实现（`server/tide-gate-probes.js`）；reader 只是批量调用者。
在 gate 侧补，`tide-regate`、reader、手工验收三处同时受益，无第二实现。

## D2 判据「已绿快照基线」从哪来

现有代码已经能读快照仓：`mapThroughSnapshot` 拉 `repos/<slug>/commits` 的
message。同一份数据里，**绿快照的基线**= 该 commit 的 message 里
`snapshot: paas gitee/main <sha>` 的 `<sha>`。取最近 N=20 条中「其自身 CI 为
success」的条目，按时间取最新一条。

## D3 ancestry 在哪跑

gate 跑在本机、gitee 历史本机有（`git fetch gitee` 由 launcher 每点做）。
`execFile("git", ["merge-base","--is-ancestor", commit, base], {cwd: repoRoot})`
退出码 0/1 即答案；非 0/1（如 git 错误）→ 回落 unknown，不猜。

## D4 安全边界

- 只认 **success** 快照的基线；红快照/判不出的快照不参与。
- 非祖先一律 unknown（note 写明缺哪种证据）；不得放宽为「大概测过」。
- 新增 detail 字段 `resolvedVia: "ancestry" | "snapshot-message" | null`，
  读面可区分两种判定来源。
