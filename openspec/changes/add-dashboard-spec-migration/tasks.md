# Tasks

## 1. 生成器改产 spec

- [x] 1.1 `scripts/generate_builtin_pack_dashboards.py`：产出 `dashboard/spec.json`（workbench-spec/1）+ preview.html（无业务逻辑）
- [x] 1.2 `server/builtin-pack-bootstrap.js`：`planPackDashboards` / `materializePackDashboards` 物化 spec，不再物化实现页
- [x] 1.3 `/api/dashboards` 每条记录加 `specDigest` 与 `source`（pack/builtin/ops）；兼容旧记录（缺字段时如实标记 legacy）

## 2. 声明/管理型看板迁移

- [x] 2.1 pack-overview / fleet-overview 的生成模板改为 spec（字段：在册岗位、技能、MCP 工具面、工具包、定位/来源/边界）
- [x] 2.2 knowledge / memory / rbac 三块 native 看板改为 spec + `<Workbench>`（经 `lib/legacy-dashboard-spec.js` 生成 workbench-spec/1 外壳，iframe 嵌入原路由并在 `spec.sources` 显式声明；原页面保留为内容源）
- [x] 2.3 4 个 static 看板按同一形态迁移（同上 iframe 外壳；原页面暂留为内容源）
- [ ] 2.4 后续迭代：为 12 条外壳看板逐一接 ability op 数据 widget，替换 iframe 后删除原手写页

## 3. 读面诚实

- [x] 3.1 读面统一封套 `{data, sources[], sampledAt, reason?}`（`lib/ability-ops.js` + `GET /api/ability-ops/:ability/:op`，`test/dashboard-read-envelope.test.mjs`）
- [x] 3.2 前端错误态/空态接入 `ui-states`（`workbench/data-client.ts` 把 ok:false/HTTP/网络/超时映射为 `states.error`，honest empty 映射 `states.empty`，无数据不写 0；`test/workbench-data-client.test.mjs`）
- [x] 3.3 数字溯源展开（sources / sampledAt）：`<Workbench provenance>` 折叠显示来源与采样时间；两宿主已传 `provenance`

## 4. 判据与负对照

- [x] 4.1 `scripts/check_pack_dashboards.py`（E14）升级：要求 `dashboard/spec.json` 存在且过 `ds workbench check`，digest 一致；手写实现红
- [x] 4.2 负对照：缺 spec.json、spec 非法、manifest 内嵌与磁盘不一致三条各自红（`test/pack-dashboard-negative-controls.test.mjs`；手写预览含 `<script`/`fetch(` 由 E14 同脚本拦截）
- [x] 4.3 统计并留证：迁移前后"手写看板实现"计数（2026-12-30 实测：仓库口径 entries 37 — spec 22（全部 workbench-spec/1，来自 22 个生成 pack-overview）/ href 15（legacy 12：builtin 5 + layer 7；自定义 pack 3）；本机 `/api/dashboards` 25 条读的是旧安装行，需重装 pack 后才会带新 digest）

## 5. 验证（交付前必跑）

- [x] 5.1 `ds workbench check` 对全部生成的 spec exit 0
- [ ] 5.2 装卸 pack 后看板出现/404 实测（`test/pack-dashboard-uninstall.test.mjs` 已覆盖；真机截图为未完成项）
- [x] 5.3 错误态与空态各一张截图（`packages/facet-components/docs/evidence/workbench-{facet,yizuo}-{error,empty}.png`，同一看板两种 reason，双宿主结构一致）
- [x] 5.4 `openspec validate add-dashboard-spec-migration --strict` exit 0
