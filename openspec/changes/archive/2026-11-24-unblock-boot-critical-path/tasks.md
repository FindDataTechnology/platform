# Tasks

## 1. 度量（先做，不做完不许改代码）

- [x] 1.1 `scripts/measure-boot.mjs`（新增，零新依赖）：分段打点，连跑 N 次，输出中位数 + p90 + 离散度 + `os.loadavg()`。
- [x] 1.2 离散度 > 20% 标记为「不可用样本」并拒绝下结论。**已实测生效**：第一次在 loadavg 24 的机器上跑，脚本直接报 `REFUSING TO CONCLUDE`。
- [x] 1.3 基线（2026-11-24，loadavg 3.1–3.6，3 次）：

  ```
  LISTEN        median 1372ms  p90 1600ms  spread 18%   usable
  INITIALIZED   median 2697ms  p90 3911ms  spread 45%   UNUSABLE
  ```

  **结论：只有 `LISTEN` 这一维可用**（1.37s，离散度 18%）。`INITIALIZED` 离散度 45%，按本 change 自己的判据不能用于任何比较——这也是为什么本 change 的默认路径是「等拆分完成 → 模块体变小」，而不是「改完再说快了多少」。

  **对既有的更正**：先前在 loadavg 24 上测出的「listen 17s / 24s」是噪声，真实基线是 **1.37s**。`web-chat-server` 规格要求「~1 秒内接受连接」，实测 1.37s 已经接近达标——**这一维的优化空间比原先判断的小得多**，真正的开销在 listen 之后（`INITIALIZED` 2.7s 且不稳定）。

## 2. 模块体瘦身（**前置已失效：见 2.0**）

- [x] 2.0 **这一节的假设不成立**。它依赖 `converge-fleet-surface` 完成拆分，而该 change 的两刀实测后都撤回了（`fleets.js` 仍 4,749 行）。且 1.3 的基线显示 `LISTEN` 已接近 1s 目标，把 `fleets.js` 惰性化的收益顶多几百毫秒——不足以抵消「中间件顺序可能偏移」的风险（design D3）。

  **本 change 的净产出是度量工具本身**，以及一个被证伪的前提（「boot 慢在 listen 前」）。真正还在的地方是 `INITIALIZED` 那 2.7s，而它不稳定到无法作为优化目标，先要弄清波动来源。

## 3. 备选路径（**未启用：2 被证伪后，本路径的前提一并消失**）

- [x] 3.0 **不启用**。路由级惰性加载是为了「listen 之前少加载」，而 1.3 的基线显示 `LISTEN` 已是 1.37s（规格要求 ~1s），可省的是几百毫秒；同时它要冒「52 个路由的注册顺序 / 中间件顺序偏移」的风险（`web-chat-server` 的既有 requirement 明确要求这两者不变）。
  **收益小于风险，且前提（boot 慢在 listen 前）已被证伪。** 不在本 change 做，也不留成「待评估」的半成品。

## 4. 收口

- [x] 4.1 度量脚本保留并可用：`node scripts/measure-boot.mjs --runs N`，它在离散度 > 20% 时明确拒绝下结论（这条判据当天就生效了一次）。
- [x] 4.2 **本次结论：不成立。** 前提「boot 慢在 listen 前」被实测证伪（真实 1.37s，先前 17s/24s 是在 loadavg 24 上测的噪声）。已如实写进 1.3。
- [x] 4.3 本 change 不动任何产品代码（只新增度量脚本），因此不存在 lint/typecheck/e2e 回归；`/api/ready` 语义未变。
