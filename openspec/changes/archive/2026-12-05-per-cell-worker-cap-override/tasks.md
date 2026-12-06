# Tasks

## 1. readCap per-cell override

- [x] 1.1 `readCap()` 优先读 `CELL_TASK_WORKER_MAX`，回退到 `TASK_WORKER_MAX`。验证：`CELL_TASK_WORKER_MAX=8 TASK_WORKER_MAX=4` → cap=8。

## 2. Spawner wiring

- [x] 2.1 `createCellRegistry` 新增 `cellWorkerMaxFor` 配置项（`(user) => number|null`）。验证：传函数后 cell env 含 `CELL_TASK_WORKER_MAX`。
- [x] 2.2 `spawnCell` 在 env 构建末尾注入 `CELL_TASK_WORKER_MAX`（在 baseEnv spread 之后）。验证：cell 进程读 `process.env.CELL_TASK_WORKER_MAX` 拿到覆盖值。

## 3. Gateway env wiring

- [x] 3.1 `gateway/index.js` 从 `TASK_WORKER_MAX_BY_CELL` JSON env 解析 map，传给 `createCellRegistry`。验证：传 `{"aloadtree@gmail.com":8}` → 该 cell cap=8。

## 4. Tests

- [x] 4.1 `CELL_TASK_WORKER_MAX=8` 覆盖 `TASK_WORKER_MAX=4` → cap=8。
- [x] 4.2 `CELL_TASK_WORKER_MAX` 未设 → 回退到 `TASK_WORKER_MAX`。
- [x] 4.3 非法 `CELL_TASK_WORKER_MAX` → 回退到 `TASK_WORKER_MAX`（或 0）。

## 5. 部署侧

- [x] 5.1 `platform.yaml` 加 `TASK_WORKER_MAX_BY_CELL: '{"aloadtree@gmail.com":8}'`。
- [x] 5.2 memory limit 7Gi→10Gi（compute-quota 同步 56Gi→60Gi）。