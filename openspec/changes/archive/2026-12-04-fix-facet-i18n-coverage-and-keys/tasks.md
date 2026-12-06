# Tasks

> 实现提交 `1eacacce7`（gitee/main）。`skip_specs: true`。

## 1. i18n 门覆盖 facet 子树

- [x] 1.1 `scripts/check-locales.js` 扫描 root 扩为 `[web/src, facet/web/src]`；裸键进入构建/CI 门。（`1eacacce7`）
- [x] 1.2 `facet/web/package.json` 的 `build` 前置跑 `node ../../scripts/check-locales.js`。（`1eacacce7`）

## 2. 补缺失键（五语）

- [x] 2.1 `common.search`、`facetCurate.loading` 已在 zh/en/ja/fr/es 五语补齐（逐语校验命中）。（`1eacacce7`）

## 3. 收敛硬编码中文

- [x] 3.1 `facet/web/src/FleetsView.tsx` 的 confirm/`实时运行流`/`编排边`/`待决事项`/`编辑·收起`/`aria-label` 收敛进 `facetFleets.*` / `fleets.*`。（`1eacacce7`）
- [x] 3.2 `StudioView.tsx`（落地/进入团队/错误/confirm）与 `ErrorBoundary.tsx` 同法 keyed（`facetShell.cast.*` / `facetShell.viewError` / `common.retry`）。（`1eacacce7`）
- [x] 3.3 全局扫描 `facet/web/src`：confirm/alert/aria-label/title/placeholder 已无硬编码中文；剩余 CJK 为品牌串（`谦面 Facet`）、注释与 `CapabilityDomainsSection` 的双语内容数据（提案 Non-goal：不做机翻）。（`1eacacce7`）

## 4. 验收

- [x] 4.1 `node scripts/check-locales.js` 在合并树（`1eacacce7`）上通过：五语各 5189 键、code-side refs OK；扩扫描前 facet 子树不入门、裸键直落线上（提案已证），扩后同树入扫描、补键后转绿。
- [~] 4.2 真机：登录切 English 打开 `#/curate`、`#/fleets`、Studio 落地未执行（live 验证，待部署后补）。
