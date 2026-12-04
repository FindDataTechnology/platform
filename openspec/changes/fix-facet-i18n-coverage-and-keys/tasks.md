# Tasks

## 1. i18n 门覆盖 facet 子树

- [ ] 1.1 `scripts/check-locales.js`：把扫描 root 从 `[web/src]` 扩为 `[web/src, facet/web/src]`（或等价），使 facet 的 `t()` 键存在性进入构建/CI 门。验证：故意在 `facet/web/src` 写一个不存在的键 → `check:locales` 判红。
- [ ] 1.2 若 `facet/web` 有独立构建，令其 `vite build` 前置跑同一校验（或复用根脚本）。验证：facet 构建在缺键时失败。

## 2. 补缺失键（五语）

- [ ] 2.1 `common.search`、`facetCurate.loading` 五语补齐（zh/en/ja/fr/es）。验证：`#/curate` 渲染不再出现裸键；五语 `grep` 命中。

## 3. 收敛硬编码中文

- [ ] 3.1 `facet/web/src/FleetsView.tsx`：把 `window.confirm`、`"实时运行流"`/`"编排边"`/`"待决事项"`/`"编辑/收起"`/`aria-label` 等可见串收敛进 `facetFleets.*`（就近补 key）。验证：切 English 后正文全英文，无残留中文。
- [ ] 3.2 `StudioView.tsx`（落地中/进入团队管理/错误/confirm）与 `ErrorBoundary.tsx` 同法 keyed。验证：切语言整页变化。
- [ ] 3.3 全局扫描 `facet/web/src` 剩余硬编码可见中文（含 `aria-label`/`title`/`confirm`/`alert`），逐条 keyed 或标为合理例外。验证：`grep` 中文可见串清单为空或逐条有结论。

## 4. 验收

- [ ] 4.1 红绿对照：扩扫描前 `check:locales` 绿但存在裸键；扩后同一树判红，补键后转绿。
- [ ] 4.2 真机：登录切 English 打开 `#/curate`、`#/fleets`、Studio 落地，正文无裸键、无中文残留。附证据。
