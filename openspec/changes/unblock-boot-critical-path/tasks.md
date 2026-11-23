# Tasks

## 1. 度量（先做，不做完不许改代码）

- [ ] 1.1 `scripts/measure-boot.mjs`（新增，零新依赖）：分段打点 `t0 启动 / t1 模块图 / t2 路由注册 / t3 listen / t4 dsh ready / t5 全初始化`，连跑 N=5，输出每阶段 中位数 + p90 + 离散度，并附 `os.loadavg()`。
- [ ] 1.2 离散度 > 20% 的运行标记为「不可用样本」并排除在结论之外；脚本退化为「全部不可用」时必须明说，不得给出一个看似正常的数字。
- [ ] 1.3 记录当前基线（`evidence/baseline-boot.txt`）。**必须包含一次静默机测量**（先确认没有并行 node 进程），否则基线无意义。

## 2. 模块体瘦身（首选路径，依赖 `converge-fleet-surface` 刀 1/2 完成）

- [ ] 2.1 前置校验：`server/routes/fleets.js` 已拆分（行数显著下降），且 1.3 的基线可复现（离散度 < 20%）。
- [ ] 2.2 用 `measure-boot.mjs` 测拆分后的模块图耗时，记录对比。
- [ ] 2.3 若 `fleets.js` 仍是最大项，继续在**它的 import 链内部**找可惰性化的子模块（`console-blocks`、`board-adapters`、`fleet-architect`），逐个评估「是否在 WS 首帧路径上」。
- [ ] 2.4 每个被惰性化的模块必须有：一次首次请求的延迟实测 + 一条「WS 首帧路径不受影响」的断言。

## 3. 备选路径（仅在 2 无效时启用）

- [ ] 3.1 评估路由级惰性加载（D3 的 `lazyModule` 形状）。**先写验证**：断言 52 个路由的注册顺序与中间件顺序在惰性化前后完全一致（`web-chat-server` 的既有 requirement）。
- [ ] 3.2 若顺序有任何偏移，**放弃本路径**并在 change 里记录原因，不做「先上后修」。

## 4. 收口

- [ ] 4.1 改动后测量（同一静默条件），记录 `evidence/after-boot.txt`，给出前后对比与离散度。
- [ ] 4.2 若改善不可复现（离散度仍 > 20%），**如实写「本次不成立」**并保留度量脚本——度量本身是这次的真产出。
- [ ] 4.3 `npm run lint` / `typecheck` / `test:unit` / e2e fast 全绿；`/api/ready` 的语义不变（503 until dsh ready）。
