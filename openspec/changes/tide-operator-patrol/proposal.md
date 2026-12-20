---
lane: deep
stories: [us-operator-proactive-patrol]
---

## Stories

- us-operator-proactive-patrol — 运维岗有常设巡检，主动管理线上事务

# Proposal: tide-operator-patrol — 运维岗的常设巡检回合（主动管理，不等来卡）

## Why

- **实测三件「没人管」的事**（2026-12-20 事故复盘）：控制面节点恢复后公网仍有 4 域 502 + 3 域 503 未自愈（节点 Ready ≠ 服务恢复）；主检出 main 与远端 main 分叉（ahead 3 / behind 37、111 项脏），launcher 的 ff-only 同步连续失败 21 次——泵在跑非 main 码；刚推上远端的 4 个 change 零台账、没点火（first-dispatch 排在 rework 后面）。三件事都在运维岗职责内，但 `tide-operator` 只有「收到卡才动」的 playbook——没人来卡就没人管，全靠主人点问才被发现。
- **目标契约**：`product-blueprints/ops.yaml` v13 的 `us-operator-proactive-patrol`（A1 巡检回合与五段清单 / A2 用 2026-12-20 实测样本回放 / A3 异常按权限分界处置与升级）。
- **benchmark**：frontier = on-call 的周期巡检（Google SRE Workbook 的 proactive monitoring / 每日集群健康巡检）：常设 owner + 固定 checklist + 数值阈值 + 异常即开单 + 升级路径。gap = 我们有机械 `tide inspect`（跨 lane 账本修复）和 dispatcher 的常设巡检回合（`tide-dispatcher-inspection` 先例），运维岗侧只有事件驱动的 playbook，没有对「集群外 / 流水线外」运维面的周期判读。lead_criterion = 五段判据在 2026-12-20 样本上把 P2/P3/P4/P5 四类异常全部点名（不是「看情况」），且无异常样本不得误报。
- **为什么现在**：`tide-operator-dispatch-channel` 正在落 operator 派发通道（ROLE_AGENTS 加 operator + operate 卡型）——本 change 的巡检载体卡需要 `--role operator`，同一波落地后运维岗才有「可被定时唤醒」的身份。

## What Changes

1. **巡检回合载体卡** `tasks.yaml` 的 `1.1`（`role: tide-operator`）：每轮按 `notes/patrol-checklist.md` 逐段跑判据，结果落 `notes/patrol-<YYYYMMDD-HH>.md`；全绿轮只写一行结论 + 时间戳（控制巡检开销）。
2. **五段巡检清单**（每段有可复制判据命令 + 数值阈值 + 异常动作）：
   - **P1 节点**：`kubectl get nodes` 非 Ready 数 = 0。
   - **P2 公网残留 5xx**：公网域名逐条 curl；「全节点 Ready 且 ≥1 域名 5xx 持续 >15 分钟」→ 异常；点名域名与状态码（502 / 503 / 000 分开记）。
   - **P3 主检出同步**：主检出 `git rev-list --count HEAD..<remote>/main` > 0 → 异常「泵在跑旧码」；同时记 drive 日志里「主树 ff-only 失败」累计行数。
   - **P4 提案池未点火**：`openspec/changes/*`（非 archive）里 `task_ledger` 0 行且目录 mtime 距今 > 30 分钟的 change → 异常；点名 change id 并跑一次 `node scripts/tide.mjs drive --first-dispatch --limit 3` 补点火。
   - **P5 外部探针心跳**：外部探针状态文件最近一轮距今 > 10 分钟 → 异常「外部探针停了」。
3. **异常处置分界**：权限内（补点火、写 notes、开 operate 卡）当场处置并留痕；权限外（主检出脏 / 分叉需重置、带外动作、重启）写 `escalated` 点名 owner，不擅自动；report_status 四槽位 incidents_seen / actions_taken / evidence_paths / escalated 齐。
4. **launcher 接线**：`scripts/tide-launch.sh` 加 `maint_run operatorpatrol ... 3600`（同 dispatchinspect 写法：`--changes tide-operator-patrol --role operator --harness claude --fleet patrol-$(date +%m%d%H) --force-redo bl-tide-operator-patrol--1.1`）。
5. **判据脚本** `scripts/check-operator-patrol.mjs`：校验 checklist 五段齐、每段有 command 与数值阈值、无「视情况而定」、含 2026-12-20 回放基线；校验 launcher 接了 operatorpatrol 行；接线前先红（负例自证）。

## Capabilities

### New Capabilities
- `operator-patrol`: 运维岗常设巡检回合的载体、五段清单与权限分界。

## Impact

- paas-tide：`openspec/changes/tide-operator-patrol/*`、`scripts/tide-launch.sh`、`scripts/check-operator-patrol.mjs`（新）。
- 运行面：launcher 每小时唤醒一轮（role: operator），证据落 `notes/patrol-*.md`。