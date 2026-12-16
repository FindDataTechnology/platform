# bootstrap-override — CI workflow 大小写过滤修复由协调岗直做（2026-12-16 19:2x）

## 事实

引擎仓（fd-memory/fd-knowledge）的全部卡 gate 恒 `ci: unknown — no CI run for commit ...`——
`server/tide-gate-probes.js` 的 workflow 过滤器 `r.workflowName === workflow`（默认 "CI"）
对引擎仓的 workflow 名「ci」大小写不符，把真跑过的 success runs 全部丢掉。
实测：`gh run list -R FindDataTechnology/fd-knowledge --commit f126f58a7...` 返回
`[{conclusion: success}]`，而 regate 判 unknown。修复后 freshness 2.1 dry-run 立即 pass。

## 为什么直做

这是所有引擎卡（5 条 change 十几张卡）的**单一阻塞点**——它们全部交付了就等这一行判词。
satellite change 的修法要过 3 张卡，每条引擎卡都烧在等待上。改动一行（大小写归一），
与 satellite 第 6 条同族但更窄，先止血；satellite 落地后若重构这里，本补丁可被覆盖。

## 真判据不豁免

`server/tide-gate-probes.test.js` 9/9 绿；regate dry-run 从 unknown→pass 是真实
因果（同一命令、同一 sha、只改过滤器）。审计：提交带本 note。
