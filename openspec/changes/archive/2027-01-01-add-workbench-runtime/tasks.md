# Tasks

## 1. spec 契约与校验器

- [x] 1.1 `packages/facet-components/spec/workbench-spec-1.schema.json`（groups / widgets / actions / sources / freshness；widget `ability`+`op` 必填）
- [x] 1.2 `packages/facet-components/spec/examples/` 放三份样板 spec（serious-text / investment-research / knowledge）
- [x] 1.3 `packages/ds/scripts/workbench-check.mjs` + `ds workbench check`（错误码 `WIDGET_ABILITY_REQUIRED` /
      `SPEC_INLINE_RENDER_FORBIDDEN` / `SOURCE_NOT_DECLARED` / `SURFACE_FIELD_NOT_ALLOWED`，支持 `--json`）
- [x] 1.4 负对照：缺 ability、含 `render`、dashboard 用了 workbench 字段、iframe 未注册来源 各一条

## 2. provider 注册表

- [x] 2.1 `src/spec/registry.ts`：`type → provider`，注册 `metric`/`table` 到既有 KPIRow/DataTable 的映射
- [x] 2.2 实现 `timeline` / `status-grid` / `log-viewer` / `graph` / `action-form` / `iframe` 六个 provider
      （全部复用 `ui-states` 的三态；provider 不发请求，数据由宿主注入）
- [x] 2.3 每个 provider 三条单测（loading / empty / error），error 带 `reason`；iframe 未注册来源用例断言零请求

## 3. Workbench 表面

- [x] 3.1 `src/workbench/index.tsx`：groups → 多个 DashboardGrid 区块；actions → 动作区（gate + confirm）
- [x] 3.2 未知 type 渲染 `unsupported` 占位并上报；ability 缺失渲染「未接线 + ability id」
- [x] 3.3 导出 `Workbench` / `WorkbenchSpec` 类型到 `packages/facet-components/src/index.ts`

## 4. 两宿主接线与一致性证据

- [x] 4.1 `web` 与 `facet/web` 各加 `/workbench/:specId` 路由（读同一 spec 来源，宿主只注入数据客户端）
- [x] 4.2 `scripts/workbench-parity.mjs`：两宿主 DOM 结构快照 + 截图，差异清单（空或带登记理由）决定退出码
- [x] 4.3 三块样板跑通并留证：截图 + 快照文件 + 差异清单

## 5. 验证（交付前必跑）

- [x] 5.1 `node packages/ds/scripts/cli.mjs workbench check packages/facet-components/spec/examples/*.json` 三份样板 exit 0；四条负对照 exit 非零且错误码正确
- [x] 5.2 facet-components 单测全绿；`node packages/ds/scripts/cli.mjs verify --full` exit 0
- [x] 5.3 `node scripts/workbench-parity.mjs --spec serious-text-board` exit 0
- [x] 5.4 `openspec validate add-workbench-runtime --strict` exit 0
