## 1. 判定

- [ ] 1.1 `server/worker-slots.js` 的 `dispatcher()` 增加 `if (task.targetType === "tool") return no("targetType=tool");`，位置紧接 a2a / cluster 两行，注释写明"工具目标没有可钉的岗位；引擎恒写 preset=<工具名>，它会混进岗位车道"——验证：`WORKER_POOL_DEBUG=1` 下日志出现 `-> fallback:targetType=tool`
- [ ] 1.2 确认判定不看 `preset` 有无——验证：单测构造 `tool` 任务（其 `preset` 就是工具名），断言不被认领

## 2. 红证明

- [ ] 2.1 先写用例、在未改动的实现上跑：`targetType=tool` 的任务必须**不被池认领**、且不得以工具名作为岗位 spawn——旧实现下这条必须失败（拿到的是一件 `websearch::web_search` 的 FakeBridge 或 `Unknown agent preset` 错误）
- [ ] 2.2 改完转绿，并断言该任务在主链上跑完（`state=done`，`workers` 计数不变）

## 3. 回归

- [ ] 3.1 `scripts/test-worker-pool.mjs` 全绿（含上一条 change 新增的回收用例）
- [ ] 3.2 `scripts/test-fleet-carrier.mjs` 全绿（同样经过 `dispatcher` 的 carrier 闸）
- [ ] 3.3 岗位目标（`persona`）的认领行为不变——验证：既有并行/persona 复用用例全绿

## 4. 上线与观测

- [ ] 4.1 出片并上线，线上 pod 内 `grep -c 'targetType=tool' /app/server/worker-slots.js` ≥ 1
- [ ] 4.2 次日 09:00 CST 之后核对 `job_1794224747477_wjg1rw` 的最新 history：不再是 `Unknown agent preset`（工具自身报错另论）
- [ ] 4.3 `openspec validate fix-pool-claims-tool-posts --strict` 通过
