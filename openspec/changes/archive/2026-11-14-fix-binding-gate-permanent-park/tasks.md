# Tasks

## 1. 实现

- [x] 1.1 `chart-refresh.js`：新增 `DEFAULT_GATE_MAX_PARK_MS = 24h` 与
      `gateMaxParkMs()`（读 `CHART_GATE_MAX_PARK_HOURS`，非正数/不可解析时用默认值）。
      验证：不设变量 = 24h；设 `0`/`abc`/`-1` 都落回默认（关掉上界等于恢复缺陷，不能靠环境变量做到）。
- [x] 1.2 门比较处加入龄期判断：指纹相同 **且** 上次成功读在界内 ⇒ 跳过；
      指纹相同但 `now - lastOkAt > 界` ⇒ 读。`lastOkAt` 缺失（从未成功读过）按「超界」处理。
      验证：单测 ②③。
- [x] 1.3 被绕过的那次 tick 在 refresh 行里带 `gate: "bypassed"`，并打一行
      `[chart-refresh] tick <bindingId> gate bypassed (last read Xh ago)`。
      验证：`db.listChartRefreshes(id).items[0].gate === "bypassed"`，且该行的 `outcome` 是真实结果（`ok`/`error`），不是 `skipped_fresh`。

## 2. 单测（红 + 绿成对）

- [x] 2.1 绿（现有行为不许退化）：指纹相同 + 上次读很近 ⇒ `skipped_fresh`，工具调用只有 `data_stats`。
- [x] 2.2 红（新判据）：把 `lastOkAt` 改到 25 小时前、指纹保持不变 ⇒ 必须读到 `read_series`，
      且 refresh 行 `gate === "bypassed"`。
- [x] 2.3 边界：`lastOkAt` 为空（从未成功读）⇒ 同样读，不被门停在第一次。
- [x] 2.4 手动刷新：指纹相同也照读（现有用例已覆盖，回归确认）。

## 3. 收尾

- [x] 3.1 `openspec validate fix-binding-gate-permanent-park --strict` 通过。
- [x] 3.2 归档前备份 `openspec/specs/`，归档后核对 delta 计数与哪些 requirement 真的被改。
- [x] 3.3 归档后跑 `openspec validate chart-data-binding --type spec --strict`（本次触碰的能力）。
