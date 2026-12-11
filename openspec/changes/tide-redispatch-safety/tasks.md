# 任务：tide-redispatch-safety

- [ ] 1.1 reclaim 循环：done 卡默认跳过（打印「已 done，跳过」），`--force-redo` 显式重跑（记 task.forced_redo）；blocked/cancelled 行为不变 — **verify**: fixture 三卡（done/blocked/queued）→ 重派后 done 卡保持 done、blocked/queued 重跑；--force-redo 时 done 也重跑且事件在
- [ ] 1.2 `tide requeue <taskId>`：cancelled/blocked → ready 保同 wave；孤儿 claim（task terminal ∧ claim active）自动清理并记事件 — **verify**: 单测两态 + 孤儿 claim fixture
- [ ] 1.3 openspec validate --strict + 归档 — **verify**: 退出码 0
- [ ] 1.4 backlog runner 多轮推进：每轮 settle 后对 queued 卡尝试 offerTask（needs 满足者转 offered），offered 非空且有产出 → 下一轮；--max-rounds 默认 10；与 1.1 done-skip 配套（第二轮 built 跳过 done） — **verify**: 真跑一条 dispatch 跑完 jobseeker 1.1→1.2→1.3 三卡（一条命令，不再整波重派）；静态判据：settle 后代码段内 offerTask 出现次数 > 0。取证见 notes/2026-12-12-g14-needs-chain-only-refuses.md

## 注意

- G13 的实证：jobseeker 1.1 在 gate pass 后被重派回收重跑（wave backlog-1797009122358-9psjwc）。
- 与 tide-wave-recovery-cli 的分界：那个管 wave close / cancel 语义，这个管重派与单卡 requeue。
