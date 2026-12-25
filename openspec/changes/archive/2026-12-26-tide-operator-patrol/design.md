# Design: tide-operator-patrol

## 载体（照 dispatcher-inspection 先例）

- 卡片 `1.1`，`role: tide-operator`，`kind: implement`（operator 的 operate 卡型由 tide-operator-dispatch-channel 落地；本卡是「写巡检证据」的可执行卡，不依赖 operate 判词）。
- launcher 的 `maint_run operatorpatrol` 每小时 `--force-redo bl-tide-operator-patrol--1.1`——同 `maint_run dispatchinspect` 的写法（节流 3600s、fleet 名 `patrol-<MMDDHH>`）。
- 幂等：同一小时重跑覆盖同一份 `notes/patrol-<YYYYMMDD-HH>.md`，不追加。

## 为什么是「巡检回合」而不是「探针」

- 既有 probe（ops-external-probe-operator-cards）是事件驱动的：断→开卡。它管「此刻红不红」，不管「节点 Ready 但服务仍 5xx」「主检出脱节」「change 没点火」这类**状态不一致**。
- 巡检回合是值班岗 routine：固定五段、固定命令、固定阈值，产一份带时间戳的判读，**没有异常也要留一行全绿**——这是与「没人来卡就没人管」的分界。

## 权限分界（A3）

| 情形 | 动作 |
|---|---|
| P2 残留 5xx | 写 notes 点名域名 + 状态码；起 operate 卡（若 operator 通道可用），否则 escalated |
| P3 主检出落后 | 只读检查 + 写 escalated（不得 reset / 清工作区） |
| P4 未点火 | 当场跑 `drive --first-dispatch --limit 3` 补点火，记输出 |
| P5 探针停了 | escalated + 最近一次心跳时间 |

## 反目标

- 不做自动修复（P3 不 reset、不重启服务）。
- 不重复 dispatcher 巡检的账本判读（`tide-inspect.mjs`）。
- 不新增守护进程：挂在现有 launcher 的 maint_run 槽位上。