---
lane: deep
stories:
  - us-dashboard-from-spec
  - us-dashboard-read-honest
---

# Change: add-dashboard-spec-migration

## Why

本机 `/api/dashboards` 25 条：static 4 / native 5 / external 3 / pack 13（线上口径更大），四种来源四套写法，
没有任何一条带 spec 或 digest。声明/管理型看板（pack-overview、fleet-overview、rbac、knowledge、memory）
占量最大、最机械，却被手写成 HTML 或独立页面，每次能力变化都要人跟着改一遍。

本 change 把它们换成"生成器产 spec → 宿主渲染"，并给读面补上"诚实"这条底线（错误态、空态、来源与采样时间）。

## Stories

- `us-dashboard-from-spec`：A 类看板由生成器产出 spec，宿主渲染；手写实现退场，`/api/dashboards` 带 digest
- `us-dashboard-read-honest`：上游失败显示错误态与 reason、无数据显示空态、每个数字带来源与采样时间

## What changes

### 1. 生成器改产 spec

- 内置包：`scripts/generate_builtin_pack_dashboards.py` 从"写 `dashboard/web/index.html`"改为
  "写 `dashboard/spec.json`（workbench-spec/1）+ 一份最小 preview.html（仅静态说明，供独立打开）"；
- `server/builtin-pack-bootstrap.js` 的物化链路（`planPackDashboards` / `materializePackDashboards`）
  同步改为物化 spec，并把 spec digest 写进 `/api/dashboards` 的每条记录；
- 声明/管理型 native 与 static 看板（knowledge / memory / rbac / pack-overview / fleet-overview）
  改用同一 spec 形态，删除各自的页面级实现（`web/src/pages/*Board*` 中只保留路由外壳）。

### 2. 宿主渲染

FACET 与壹座都通过 `add-workbench-runtime` 的 `<Workbench>` 渲染 spec；宿主不再认识"看板"这个对象，
只认识 spec 来源（pack / builtin / ops）。装卸 pack 时 spec 随之出现/消失（沿用现有 pack-dashboard 404 语义）。

### 3. 读面诚实

- 服务端读面统一返回 `{ data, sources[], sampledAt, reason? }`；
- 前端：上游 5xx/超时 → `ErrorState`（带 reason，KPI 不渲染成 0）；无数据 → `EmptyState`（带 reason，与错误态可区分）；
- 每个数字可展开看到 `sources` 与 `sampledAt`，值与响应字段一致。

### 4. 判据升级

现有 E14（看板必须有非空 dashboard、entry 在 files 内、内嵌=磁盘一致）升级为：
**看板必须由 spec 生成**——磁盘上 `dashboard/spec.json` 存在且通过 `ds workbench check`，
内嵌副本与磁盘 digest 一致；手写 `index.html` 只允许存在 preview 形态（无业务逻辑、无数据请求）。

## Impact

- 代码：`scripts/generate_builtin_pack_dashboards.py`、`server/builtin-pack-bootstrap.js`、
  `facet/*dashboard*` 路由、`web/src/pages/`（删实现留外壳）、`scripts/check_pack_dashboards.py`（判据）、
  相关单测与 E14 负对照。
- 跨仓：`fleet-packs` 的 `tooling/generate_pack_dashboards.py` 同构改造，作为紧随其后的独立 change
  （本 change 只保证内置包与 native/static 走完，且接口对其可用）。
- 依赖：`add-workbench-runtime` 必须先落地（否则没有渲染器与校验器）。
- 验收：手写看板计数归零或仅剩 preview、`/api/dashboards` 带 digest、错误态/空态各一条截图。
