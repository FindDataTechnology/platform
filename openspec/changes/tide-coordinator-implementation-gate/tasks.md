# 任务：tide-coordinator-implementation-gate

- [ ] 1.1 判据函数：给定一个提交范围，分类每个提交（lane-worker（有 tide(taskId) 标记）/ coordinator-override（body 带理由）/ orphan（源码改动且两者皆无）） — **verify**: 单测三类各一例 + 一个 mixed range
- [ ] 1.2 CLI 面：`probe-coordinator-implementation.mjs --since <ref>` 扫本轮提交，orphan 列名 exit 1、override 列出不阻塞 exit 0、无 orphan exit 0；登记 chain-probes.json（fd-infra-deploy 仓，跨仓项单列） — **verify**: 对今晚的提交范围跑：应列出六次手修的 commit（作为负例基线）
- [ ] 1.3 接入 pre-push（或 launchd 20min 读者）：orphan 在 push 时告警（不阻塞推送——推送阻塞会激励 SKIP 绕过）；launchd 版本红则进 hygiene 红项 — **verify**: 推一个带 orphan 的测试分支看告警文本
- [ ] 1.4 openspec validate --strict + 归档 — **verify**: 退出码 0

## 注意

- **不要做成阻塞推送**：今晚的教训是「阻塞即激励绕过」（SKIP_LINT_HOOK 已有先例）。可见 + 点名 + 进红项台账足够。
- 判据面必须覆盖「源码」，不是「所有提交」——openspec/docs/快照类提交天然是协调者的。
