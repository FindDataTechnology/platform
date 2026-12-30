# Tasks: shared-claim-d5-derived-unit

## 1. 实现

- [x] 1.1 `agent-runner/test/shared-claim-lifecycle.test.mjs`：outsider 探测改用 `deriveSharedWorkspaceUnit(root)`，与 runner 认领键一致

## 2. 验证（2026-12-31 实测）

- [x] 2.1 修前真跑复现红：`200 !== 409`（探测的是描述符字面 `u-d5`，不是 runner 持有的派生键）
- [x] 2.2 修后 `PYTHONPATH=/Users/chengsishi/finddata/fd-workspace-mcp node --test --test-concurrency=1 agent-runner/test/shared-claim-lifecycle.test.mjs` → 1/1 pass、0 skip
- [x] 2.3 全量回归（`WANXING_PG_URI` + `FLOTILLA_PG_URL` + `PYTHONPATH`）→ 268/268 pass、0 skip

## 3. 备注

- 回归命令口径：`PYTHONPATH=<fd-workspace-mcp> WANXING_PG_URI=… FLOTILLA_PG_URL=… node --test --test-concurrency=1 agent-runner/test/*.test.mjs`，三者缺一都会出现「绿但被 skip」。
