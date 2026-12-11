# 任务：mig61-test-residue

- [ ] 1.1 四文件全部转绿（maxruns/softstop/retry-policy/flow-e2e），每族的修法选择写 rationale；六文件全家桶不回归 — **verify**: 五个判据命令全绿

## 注意

- softstop ③ 的意图（标记要到落盘面）不许改成恒真——要么实现侧在「历史行变更」时同步
  写 legacy mirror（若 legacyFilePresent），要么夹具先 seed 一个旧 jobs.json 再断言。
- retry-policy 多为 `null (reading 'state')`——check `freshEngine`/reload 夹具是否 6.1 形状。
