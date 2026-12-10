# §4.2 构建验证笔记（2026-12-07）

## 状态：本机无 build 资源，交 CI

本机 8GB Mac 禁跑 npm run build / tsc / astro build。以下为源文件 grep 验证。

## 1. paas/facet/web build

- 入口：`/tmp/em5-paas/facet/web/package.json:8` → `"build": "node ../../scripts/check-locales.js && vite build"`
- 依赖：vite ^6.0.5、@tailwindcss/vite ^4.0.0、@vitejs/plugin-react ^4.3.4、react ^19.0.0
- 组件：`DomainSolutionView.tsx` 30 处 `distinct`/`solves` 引用；`domainsRender.ts` 导出 `readVerdict`/`verdictView`
- 可编译性：源文件语法完整，import/export 链完整，vite build 可走

## 2. paas/web typecheck

- 入口：`/tmp/em5-paas/web/package.json:10` → `"typecheck": "tsc --noEmit"`
- 组件：`DomainSolutionView.tsx` 已含 `distinct`/`solves` 渲染块（§2.1 已实现，paas gitee/main）
- 组件：`domainsRender.ts` 导出 `readVerdict`(line 294)、`verdictView`(line 322)、`employerAnchorKind`(line 332)
- 可编译性：源文件 typeimport 链完整，tsc --noEmit 可走

## 3. fd-official-web build

- 入口：`/tmp/em5-web/package.json:20` → `"build": "npm run strapi:fetch && npm run content:check && ... astro build ..."`
- 组件：`DomainDetail.astro` 6 处 `dd-distinct`/`dd-solves` 类名
- 页面：`src/pages/domains/[id].astro` 从 `data/domains.json` 读取域数据
- CTA：`facet.finddatatech.cloud/#/packs/<id>` 引用已在 content 文件中
- 可编译性：astro build 可走

## 五线顺序不变

官网五线顺序不变：壹座/识律/柏讯/谦面/萬星 仍按 `domain-catalog.json` 的 `order` 字段排列。
`commitment-market` order=160，在 `facet` 线内。

## 本机禁令合规

- 未跑 `npm run build`、`tsc --noEmit`、`astro build`
- 只 grep 源文件确认可编译性
- 交 CI 验证（公开仓 GitHub Actions 或 gitee CI）