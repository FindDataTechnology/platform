# Proposal

## Why

2026-12-02 真机走查 facet.finddatatech.cloud 发现三处都发生在**匿名访客第一屏**的断点：英文界面精选卡有 1/3 名字与描述仍是中文；390px 下市场筛选区占满首屏，第一张卡落到约 750px 之后；介绍页首屏主行动「打开创作台」与「从这里开始」第一步「浏览素材目录」指向相反。上一轮 `facet-all-pages-refinement` 已把页面手艺收敛过，剩下的是**入口路径本身**的选择问题，值得单独成一个小 change 而不是再开一轮全页精修。

## What Changes

- **英文首屏内容轨补齐**：精选/在架条目的展示字段在 en 界面不再出现中文主轨回落；缺 en 轨的条目不占据精选位（内容补轨后自动恢复）。不改变非精选条目既有回落契约。
- **市场筛选在窄屏折叠**：390px 下筛选区以「筛选（N 项生效）」摘要呈现，展开后才列出线/领域/未归类 chip；首张卡在首屏内可见。展开状态与筛选值一样在 URL 中保持，刷新不丢。宽屏布局维持现状。
- **介绍页主行动改为浏览**：首屏主 CTA 指向「从这里开始」的第一步（浏览素材目录），创作台降为次级入口；两者都不要求登录即可理解去向。
- 不改 slug、路由 hash、packId、API 形状、i18n 键名、CLI 契约；不改共享组件在壹座 Store 面的视觉规则，只修两宿主共有的窄屏可达性。

## Capabilities

### New Capabilities

（无新能力：三处都是既有门面行为的细化。）

### Modified Capabilities

- `facet-platform`: 介绍页首屏主行动与「从这里开始」第一步同向；创作入口为次级。
- `pack-marketplace`: 精选条目的五语展示字段完整；窄屏筛选可折叠且不牺牲列表可达性与筛选持久性。

## Impact

- `facet/web/src/IntroView.tsx`（或介绍页首屏所在组件）、`facet/web/src/App.tsx`（首屏 CTA 落点）。
- `web/src/components/packs/PackMarketView.tsx`（双宿主共享）：窄屏筛选折叠与 URL 持久化；壹座 Store 面同步验收。
- 供应商/内容侧：精选条目的 en 名称与描述注释轨（`market-annotations.json` 或既有 locale 叠加块），只补展示字段，不改包内容。
- 守卫：`check-locales.js` 五语 parity、`test-facet-shell-labels.mjs`、`design-lint.mjs`、web typecheck/build；真机 390px 截图 + 五语抽三 + 双宿主对照。
- 出片：facet 站与壹座 Store 面同片验收，资产 hash 变化为准。
