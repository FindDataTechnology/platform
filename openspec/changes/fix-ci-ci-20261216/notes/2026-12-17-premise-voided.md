# 前提已消失：本 change 的目标红是 rescue 波倒灌造成，已由回滚修复（2026-12-17 03:5x）

自动立案（12-16 16:46）时 CI 红的 7 个失败文件（knowledge×5 + regate-snapshot-pin +
plugin-host）：
- knowledge×5：根因 = fd-knowledge 0.1.4 realpath 校验要 shared 目录——已由
  f52dc29b6 / 8b0f18aec 在 main 修掉（本地 28/28 绿）。
- regate-snapshot-pin：是 live change `gate-snapshot-pin-discipline` 2.2 的验收测试，
  实现由该 change 的 merge 卡收编，不属于本 change。
- plugin-host 的 ac-oct-2：主树 34/34 绿（lane 旧树不可信）。

处置：两卡 cancelled。风险实体 = lane 树里挂着一个 **对 stale main 的未完成 merge**
（620 个 staged 文件包含 12-17 已被 revert 删除的 22 个 rescue 测试），一旦收编会把
今晚的修复整体倒灌回去。lane 进程与 rework runner 已杀，worktree 待回收。

教训并入 rescue-wave-revert/audit.md 与 fix-ci 立案逻辑：**自动立案时先核对红的
commit 是否仍是 main 的导出面缺失**，red 可能来自 main 自身的一次整文件倒灌而不是
待修的代码。
