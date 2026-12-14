---
stories: [us-tide-ci-verdict-per-delivery]
---

## Stories

- us-tide-ci-verdict-per-delivery

# Proposal: tide-snapshot-pump-not-starving

## Why（2026-12-14 深夜双重实证）

**形态：泵存活≠泵有效。** 快照泵每个 tick 都「正常运行」（rc=0、锁拿到、日志有输出，
launchd 心跳正常），但连续 5 小时没有切出任何新快照（223d538a5 → 最后一刀之间的
实际空窗）。快照是 ci 判据的唯一供给面——它饿 5 小时，全部 ci-wait 卡就饿 5 小时，
形成「泵绿→CI 面全红」的假象型饿死（与 queued 黑洞、aging 缺陷同族：状态可见性 ≠
推进能力）。

两个叠加根因（今晚分别实测）：

1. **谱系门读不到基线就拒切，且无自动降级**（今晚主因，finddata-40 实测）：
   `/tmp/paas-ci-mirror.log` 原文「judge ⊘ 从 pod 读不到 /app/BUILD-INFO.json 的
   baseCommit（pod 名/命名空间/上下文写错，或没有 exec 权限）判不出不是通过」→
   「✗ 谱系判不出，切片被拒」。pod 离线/kubectl 上下文漂移期间，**每一拍都会被拒**，
   泵日志只有一行 ✗，看起来像正常工作。今晚只能人工 `SNAPSHOT_SKIP_LINEAGE_CHECK=1`
   绕过（该口子在 AGENTS.md 明文允许但必须人记）。
2. **busy guard 在长 CI 队列下恒真**（finddata-39 03:05 取证）：任何
   queued/in_progress run 即跳过（设计正确——防取消 CI），但 CI 排队长时该条件
   几乎恒真；配合谱系门，泵整晚空转。

## What Changes

1. **谱系门三态化 + 有限降级**：判不出（pod 不可读）与判不过（谱系真断）分开；
   「判不出」在连续 N 拍（默认 3，约 15 分钟）后自动带
   `SNAPSHOT_SKIP_LINEAGE_CHECK=1` 等价语义切刀，并在提交信息写明
   「[lineage-unreadable: <pod错误摘要>]」——把今晚的人工动作变成有界的自动动作，
   同时保留痕迹。
2. **busy guard 加时长上限**：队列持续 >T（默认 45 分钟）则不再跳，改为
   「等当前最快结束的一批 run 完成即切」（用 gh run list 的 createdAt 排序）——
   仍在设计意图内（不主动 cancel），但饿不死判据面。
3. 泵的日志行升级：每拍至少一行 `pump: skipped(<reason>) since <ts> (age <n>m)`，
   age 超阈值时打 WARN——「泵存活但已饿 N 分钟」必须自己能喊出来（有闸有读者）。

## 判据

- 单测：谱系判不出连续 N 拍 → 自动 skip 且提交信息带 `[lineage-unreadable]`；
  判不过（真断）→ 仍拒。busy 队列 age > T → 不再 skip。
- 真跑：模拟 pod 不可读的 fixture（mock kubectl 失败）跑 N 拍，断言快照切出且
  消息带标记；负例：谱系真断时快照拒切。

## 不做

- 不改 busy guard 的「不 cancel 任何 run」语义——防取消是对的，只加有界等待。
- 不动 SNAPSHOT_SKIP_LINEAGE_CHECK 的显式人工口子（保留为最强逃生门）。
