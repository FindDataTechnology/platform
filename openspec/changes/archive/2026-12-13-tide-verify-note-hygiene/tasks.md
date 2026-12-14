# 任务：tide-verify-note-hygiene

- [ ] 1.1 tide-regate 的 verify note 改为 `<taskId>` 幂等文件，内容含最新 gate 指纹 — **verify**: 同卡两次 regate 后 notes 只有一个文件
- [ ] 1.2 存量清理：已堆积的 verify-<epoch>.md 按 taskId 合并 — **verify**: 每个 change 的 notes 目录无 *epoch* 形式文件

## 注意

- 历史不丢：task_events 的 gate_settled 是权威全量，笔记只是人读快照。
