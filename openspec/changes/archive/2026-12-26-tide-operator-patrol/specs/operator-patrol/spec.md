# operator-patrol — 运维岗常设巡检回合

## Purpose

**实测三件「没人管」的事**（2026-12-20 事故复盘）：控制面节点恢复后公网仍有 4 域 502 + 3 域 503 未自愈（节点 Ready ≠ 服务恢复）；主检出 main 与远端 main 分叉（ahead 3 / behind 37、111 项脏），launcher 的 ff-only 同步连续失败 21 次——泵在跑非 main 码；刚推上远端的 4 个 change 零台账、没点火（first-dispatch 排在 rework 后面）。三件事都在运维岗职责内，但 tide-operator 只有「收到卡才动」的 playbook——没人来卡就没人管，全靠主人点问才被发现。

## ADDED Requirements

### Requirement: 运维岗有常设巡检回合
`tide-operator-patrol` SHALL 是一张 `role: tide-operator` 的载体卡（1.1），launcher SHALL 以 `maint_run operatorpatrol` 的 3600s 节流每小时 `--force-redo` 唤醒一轮；每轮产出 `notes/patrol-<YYYYMMDD-HH>.md`，同一小时重跑覆盖同一份文件；无异常轮 SHALL 只写一行「全绿」+ 时间戳。

#### Scenario: 定时唤醒并落盘
- WHEN launcher 的 operatorpatrol maint_run 到点（3600s 节流）
- THEN 启动 `tide-run-backlog --changes tide-operator-patrol --role operator`，跑 1.1 卡并把 `notes/patrol-<YYYYMMDD-HH>.md` 落盘

#### Scenario: 全绿轮不写长文
- GIVEN 当轮五段判据均无异常
- WHEN 生成 patrol note
- THEN 文件只有一行「全绿」结论 + 时间戳，不展开五段

### Requirement: 五段巡检清单带判据与数值阈值
巡检清单 SHALL 含 P1 节点 / P2 公网残留 5xx / P3 主检出同步 / P4 提案池未点火 / P5 外部探针心跳 五段；每段 SHALL 有可复制判据命令与数值阈值（P2 >15 分钟、P3 behind >0、P4 `task_ledger` 0 行且 mtime >30 分钟、P5 >10 分钟）；清单 SHALL NOT 含「视情况而定」类无判据措辞。

#### Scenario: 用 2026-12-20 实测样本回放
- WHEN 用 2026-12-20 的实测值复跑五段判据（节点 Ready 但 4 域 502 + 3 域 503；主检出 behind 37、ff-only 失败 21 次；4 个 change 零台账；探针心跳过期）
- THEN 四类异常（P2/P3/P4/P5）全部被点名：7 个域名的状态码、behind 与失败计数、4 个未点火 change id

#### Scenario: 无异常输入不误报
- GIVEN 节点全 Ready、全域名 200/404、主检出 behind 0、提案池无零行 change、探针心跳新鲜
- WHEN 跑五段判据
- THEN 输出一行「全绿」，不虚构异常

### Requirement: 异常按权限分界处置与升级
权限内（补点火、写 notes、开 operate 卡）SHALL 当场处置并留痕；权限外（主检出脏/分叉重置、带外动作、重启）SHALL 写入 `escalated` 并点名 owner；report_status 的 `incidents_seen` / `actions_taken` / `evidence_paths` / `escalated` 四槽位 SHALL 齐。

#### Scenario: 主检出分叉升级
- GIVEN 巡检发现主检出与远端 main 分叉且工作区脏
- WHEN 生成 patrol note
- THEN `escalated` 点名 owner + 事实（behind 数 / 脏项数 / ff-only 失败行数），不执行 reset 或清工作区

#### Scenario: 未点火 change 当场补点火
- GIVEN P4 点名 change X 零台账且 mtime 超 30 分钟
- WHEN 巡检回合处置
- THEN 当场跑 `node scripts/tide.mjs drive --first-dispatch --limit 3` 并在 note 记输出；`actions_taken` 有该条