# Tasks

## 1. 生成器改产 spec

- [x] 1.1 `scripts/generate_builtin_pack_dashboards.py`：产出 `dashboard/spec.json`（workbench-spec/1）+ preview.html（无业务逻辑）
- [x] 1.2 `server/builtin-pack-bootstrap.js`：`planPackDashboards` / `materializePackDashboards` 物化 spec，不再物化实现页
- [x] 1.3 `/api/dashboards` 每条记录加 `specDigest` 与 `source`（pack/builtin/ops）；兼容旧记录（缺字段时如实标记 legacy）

## 2. 声明/管理型看板迁移

- [x] 2.1 pack-overview / fleet-overview 的生成模板改为 spec（字段：在册岗位、技能、MCP 工具面、工具包、定位/来源/边界）
- [x] 2.2 knowledge / memory / rbac 三块 native 看板改为 spec + `<Workbench>`（经 `lib/legacy-dashboard-spec.js` 生成 workbench-spec/1 外壳，iframe 嵌入原路由并在 `spec.sources` 显式声明；原页面保留为内容源）
- [x] 2.3 4 个 static 看板按同一形态迁移（同上 iframe 外壳；原页面暂留为内容源）
- [x] 2.4 12 条外壳看板接 ability op 数据 widget：`lib/board-ops.js` 提供 16 个 provider（端口探活/闸门回执/harness 目录/tide 波次与包与容量/connector server 与凭证/artifact 回执/rbac 策略/注册目录），全部读本机真实源；失败 `ok:false`+code、零行 `empty:true`、绝不补 0；平台页承载的 knowledge/memory/ciyuan 显式 `SOURCE_UNAVAILABLE` 并点名页面（`test/platform-board-spec-ops.test.mjs` 6 条）
- [x] 2.5 原手写页内嵌下线：12 条 builtin/layer 看板的 `page` iframe 组已从 spec 删掉，整页改由 spec 自身渲染；页面 URL 仍写进 `spec.sources.page`，退为右上角「打开完整页面 ↗」外链。实测 `/api/dashboards` 25 条：`with page iframe 0`、`specErrors 0`（证据 `board-live-tide-sprint-no-iframe.png`）。该约束由 `test/dashboard-legacy-migration.test.mjs`（"never embeds it"）与 `test/platform-board-spec-ops.test.mjs`（无 iframe、sources 仍留 href）双向钉住
- [x] 2.6 物理删除原手写页（最后一条 builtin 手写页 `observability.html` 下线，2026-12-31）：原页 12 个 `<h2>` 区块逐一迁成 `builtin:observability` 的 workbench-spec/1 widget（`lib/platform-board-spec.js` 共 17 个 widget），取数走新 ability op `facet-runtime-observability/obs.*`（`lib/observability-ops.js`，14 个 provider 经请求上下文回读同源 `/api/*` 读面；`facet/web/public/domains.json` 与 `web/public/domains.json` 同步声明 op+widget）。判据脚本修了两处失真后放行：区块只认 `<h2>`（`<h1>` 是页标题、由看板头显示）、标题取 badge 前的静态文本（`<span class="pill">` 实时计数与尾部链接不算标题）。实测 `node scripts/dashboard-retirement-plan.mjs --strict` exit 0（0 page-only / 0 hand-written pages）；`facet/web/public/observability.html` 与 `dist` 副本已删、`dashboard-catalog.js` 去掉 `href`（看板不再挂死链）；`artifacts.html` / `work-narratives.html` 的旧链改指 `/#/dashboards/builtin:observability`。3223 实测 `/api/dashboards`：`builtin:observability` `renderMode=workbench`、`specErrors 0`、18 widget（17 数据 + 1 说明），14 个 obs op 全 200；headless 连测 3 次 18 widget / 0 错误 / 0 空表，证据 `board-live-observability-unified.png`。契约由 `facet/observability-board.test.mjs`（10 条：页已删/区块覆盖/声明一致/op 行为/失败诚实/空值不画 0）取代旧 `observability-html.test.mjs`。遗留说明：旧页的写操作（能力修订草稿批准/应用/拒绝 POST、对比与 cohort 选择器、观测助手对话框）不在只读看板 surface 内，API 与 CLI 仍在，看板只保留读面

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
- [x] 5.2 装卸 pack 后看板出现/404 实测：`scripts/pack-dashboard-install-proof.mjs` 用真实 HTTP 走装/卸 6/6（baseline 0 → 装后出现 `pack:bench:workbench` → 抹掉磁盘产物仍 200（即时物化）→ 卸后消失 → 404），证据 `packages/facet-components/docs/evidence/pack-dashboard-install-proof.json`，另有人眼截图 `pack-installed-hub.png` / `pack-uninstalled-hub.png`（My packs 13→14→13）
- [x] 5.3 错误态与空态各一张截图（`packages/facet-components/docs/evidence/workbench-{facet,yizuo}-{error,empty}.png`，同一看板两种 reason，双宿主结构一致）
- [x] 5.4 `openspec validate add-dashboard-spec-migration --strict` exit 0
