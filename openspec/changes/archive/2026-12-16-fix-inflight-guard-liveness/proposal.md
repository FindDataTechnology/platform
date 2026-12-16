story: none
story_exempt_reason: "一次性事故修复：恢复既有调度判据——in-flight guard 的本意是「有活回合的 change 不重复派发」，实测退化成「僵尸进程永久钉死派发」。"
---

# Proposal: fix-inflight-guard-liveness — in-flight guard 加活性复核，僵尸 runner 不再钉死 change

## Why（2026-12-16 06:0x 实测）

`tide-drive.mjs` 的 in-flight guard（`inFlight()`，1588-1606 行）有两支：
①台账 `status IN ('running','claimed')`；②`pgrep -f laneAlivePattern(changeId)` 后
用 `ps` 确认命令是 `node .*tide-run-backlog\.mjs`。第二支只问「进程存在」，
**不问「进程里还有没有活的回合」**。实测事故：

- PID 86693（`tide-run-backlog --changes equip-operator,...,fix-config-auth-refresh`）
  的 facet chat 子进程全部退出（`pgrep facet chat` = 0）、它管的卡要么 done 要么被
  requeue 出批，但 node 主进程僵着 **42 分钟**。`pgrep` 持续匹配 →
  drive 每拍把 `fix-config-auth-refresh` 判 `in flight` → **整条 change 的派发被
  一个假活进程钉死**。`kill -TERM` 后下一拍立刻排 planned 第一。

这不是孤例形态：任何 runner 在 createWave 失败、信号竞态或 doubao 回合卡死后
都可能留下「主进程在、子回合死」的僵尸。

## What Changes

`inFlight()` 第二支加**活性复核**：匹配到 runner 进程后，再验其一——
- 有 live 子进程（`pgrep -P <pid>` 命中 facet/ACP 类进程），或
- 主进程 CPU 时间在最近一个采样窗有增长（`ps -o time=` 两次间隔 2s 比对）。

两者皆无 → 该 runner 视为**僵尸**：不判 in-flight，并记一行告警
（`tide drive: zombie runner <pid> for <change> — ignored`）。进程本身不由 drive
杀（杀进程是运维动作，交 tide-operator 的 playbook；drive 只是不再被它挡住）。

## 判据（负例自证）

1. 纯函数注测：给定 `{pgrepHit: true, liveChildren: 0, cpuAdvanced: false}` →
   `isZombieRunner` true；`liveChildren: 1` 或 `cpuAdvanced: true` → false。
2. 负例：活 runner（有子进程增长）绝不被判僵尸——用 fixture 模拟两拍 CPU 时间，
   断言活进程恒 false（防止「杀活 lane」类回归）。
3. 真数据：构造一个 `sleep 600` 假 runner 进程（argv 含 tide-run-backlog.mjs），
   无子进程无 CPU 增长 → drive dry-run 对该 change 不再报 in-flight。
