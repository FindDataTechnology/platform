# Proposal

## Why

`scripts/migrate-single-to-cell.mjs`（migrate-fd-prod-cells 4.1/4.2）按 plan 逐项
`cp` 到**最终位置**（:158-168），中途任何失败都会留下「一半已复制」的目标树。

下一次运行的安全检查是「目标非空就拒绝」（:149-156），所以脚本被自己的半成品
永久卡死：既不能续跑（会叠加拷贝，设计明确拒绝），也不能重跑（target not empty），
恢复只能靠人工判断哪些目录是这轮复制的、逐个删除。这正是 cutover 最不能出现的
状态——单进程平台已停、目标又不可用。

## What Changes

- 复制阶段改为**原子迁移**：先在 `<cellRoot>/.migrate-<userId>-<pid>-<ts>/` 内
  复制整份 plan（同一文件系统，后续都是 rename），在 staging 上做
  `--stamp-unowned` 与文件数校验。
- 校验通过后按顶层条目 `rename` 到 cellRoot；任一 rename 失败则删除已移动条目、
  删除 staging、退出非零（源树始终未动，回滚即清理）。
- 复制/校验失败只清理 staging，**最终目标完全不动**，因此同一 cell root 可以直接
  重跑。
- 成功后的重跑仍报 `target not empty`（保留原有防叠加语义）。

## Impact

- 能力：`migrate-fd-prod-cells` 的 4.1/4.2 安全要求（可重入、失败不留半成品）。
- 文件：`scripts/migrate-single-to-cell.mjs`。
- 风险：低——迁移是离线一次性运维动作；staging 与最终位置同盘，rename 原子。
  磁盘需要额外一份 staging 空间（与源等量），迁移窗口内可接受。
- 负例：源 dsh 目录不可读导致复制中途失败 → cell root 无 user 树、无 gateway 文件、
  无残留 staging，修好权限后同一 cell root 重跑成功。

## Evidence (before)

旧实现：`for (const step of plan) { await cp(step.from, step.to, ...) }` 直接写最终
路径；失败时已写部分留在 target。安全闸只检查 target 非空即 fail，没有回滚。
