# Tasks

## 1. 单位修正

- [ ] 1.1 `facet/web/src/MineView.tsx:118`：`new Date(s.subscribedAt * 1000)` 去掉 `* 1000`（按毫秒）。验证：日期显示为真实订阅日，不再是 5 万年/Invalid Date。
- [ ] 1.2 `web/src/lib/packs-api.ts:1229` 注释改为「epoch milliseconds」。
- [ ] 1.3 全局排查 `subscribedAt`/`publishedAt` 其它消费点，统一毫秒。

## 2. 验收

- [ ] 2.1 单测/组件测：给定 `subscribedAt=1796303521038` 渲染出正确日期。
- [ ] 2.2 真机：打开「我的订阅」日期正确。附证据。
