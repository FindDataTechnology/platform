# Proposal

## Why

谦面壳层的 i18n 门对 `facet/web/src` **完全失明**，且多处正文写死中文——「五语产品」名不符实：

1. **`check-locales` 只扫 `web/src`。** `scripts/check-locales.js:92` `webSrc = path.join(root, "web", "src")`，`:134` 只 `walk(webSrc)`；facet 源码在 `facet/web/src`（同仓另一子目录），不被扫描；`facet/web/package.json` 也只有裸 `vite build`，无 locale 校验。于是两处字面量键缺失一路绿灯：
   - `facet/web/src/CurateView.tsx:240` `t("common.search")`（`common` 无 `search`）。
   - `facet/web/src/CurateView.tsx:353` `t("facetCurate.loading")`（只有 `loadingMore`）。
   部署 bundle 已佐证这两个字面量在线上、字典无值——生产渲染裸键。
2. **「我的团队」整页正文写死中文。** `facet/web/src/FleetsView.tsx` 约 23 条可见串是硬编码中文（`:298` `window.confirm("删除这个岗位？…")`、`:661` `"实时运行流"`、`:892` `"编排边"`、`:950` `"待决事项"`、`:746` `"编辑/收起"`、`aria-label` 等），切到 English 只变标题不变正文。`StudioView.tsx` 落地/错误/confirm 同病；`ErrorBoundary` 只有中英双语。

这是「fleets.promote 裸键」同类坑的根因：i18n 门扫不到 facet 子树 + 硬编码文本根本触发不了键扫描。

## What Changes

- **扩扫描域**：`check-locales.js` 的 `webSrc` 改为遍历 `[web/src, facet/web/src]`（或加 `facet/web/src` 为额外 root），让 facet 子树的键存在性进入构建/CI 门。
- **补缺失键**：给五语补 `common.search`、`facetCurate.loading`。
- **收敛硬编码**：把 `FleetsView`/`StudioView`/`ErrorBoundary` 的可见中文串收敛进 `facetFleets.*` / `studio.*` / `common.*` 键（多数语义已有或就近补）；confirm 文案与 `aria-label` 一并 keyed。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复既有五语 parity 门的扫描域与 facet 文案，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `scripts/check-locales.js`、`facet/web/src/CurateView.tsx`、`FleetsView.tsx`、`StudioView.tsx`、`ErrorBoundary.tsx`、`facet/web/src` 的 locale 资源。
- 影响人群：所有非中文用户（切换语言后正文仍中文）。

**Non-goals**：不改「能力域 es/fr/ja 回退中文」的既定不机翻策略；不做机翻。
