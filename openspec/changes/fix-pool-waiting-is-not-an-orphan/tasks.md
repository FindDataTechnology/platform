## 1. 池向引擎暴露等待集合

- [ ] 1.1 `server/worker-slots.js` 暴露只读快照（返回当前 `waiting` 的副本；池未注册时返回 `null`）——验证：单测断言池停用返回 null、启用时返回数组副本，且改动副本不影响内部队列
- [ ] 1.2 `attachWorkerPool` 把该快照注册给引擎（与 `setSlotDispatcher` 同形的一次性注册），引擎侧提供 setter——验证：注册后引擎能读到；未注册时引擎行为与变更前逐字节一致

## 2. 判据接入（两处，同一谓词）

- [ ] 2.1 `queueHealth()` 的 orphaned 计算排除池持有项——验证：构造"池持有 2 条 + 无 pending + 无在跑"，断言 `orphaned === 0` 且 `degraded === false`
- [ ] 2.2 `sweepStaleQueuedFires()` 不重派池持有项——验证：同一构造下跑 sweep，断言零重派（不产生 "off the chain" 日志、任务仍在池队列）
- [ ] 2.3 真孤儿仍自愈：池持有为空时，同构造必须被判 orphaned 并重派——验证：把快照置空，断言 orphaned>0 且重派发生（证明 2.1/2.2 没有把自愈一起关掉）
- [ ] 2.4 池未注册（cap 0）时两处判据退化为既有两态——验证：cap 0 下既有 queue-health 与 orphan 用例全绿

## 3. 认领幂等

- [ ] 3.1 `dispatcher` 入队前查重（已在等待队列中的 id 不再追加），仍返回 true——验证：连续两次 dispatch 同一任务，断言等待队列长度只 +1
- [ ] 3.2 重复认领不导致重复执行——验证：构造重复认领后释放槽位，断言该任务被执行恰好一次（用现有 FakeBridge 计 prompt 次数）
- [ ] 3.3 `queuedBy === "human"` 的任务同样受幂等保护——验证：对 human 点火任务做同样两次 dispatch，队列长度只 +1

## 4. 回归

- [ ] 4.1 `node --test scripts/test-worker-pool.mjs scripts/test-queue-health.mjs scripts/test-queue-staleness.mjs` 全绿——验证：命令退出码 0 且计数与基线一致（现基线 48 条）
- [ ] 4.2 反向验证：把 2.1 的排除改回原判据，2.1 的用例必须转红；改回即绿——验证：临时改动后运行该用例
- [ ] 4.3 `scripts/lint-changed.mjs` 对本次改动文件通过——验证：退出码 0

## 5. 收口

- [ ] 5.1 `openspec validate fix-pool-waiting-is-not-an-orphan --strict` 通过——验证：返回 valid
- [ ] 5.2 出片后产线复核：池有等待时 `/readyz` 的 `degradedCells` 不再恒真，且日志不再每分钟重复同一批 id——验证：连续 10 分钟采样 `/readyz` 与日志，`degraded` 随真实故障变化、重复行消失
- [ ] 5.3 归档——验证：`openspec archive fix-pool-waiting-is-not-an-orphan --yes --strict` 成功

## 6. 关联（不在本单实施）

- [ ] 6.1 在 `fix-operator-ignition-priority` 的 design 里补一句：池等待的"可见性"由本单修，该单只处理排序——验证：两处文档互相指向，不重复描述同一机制
