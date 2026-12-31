# mobile-control-plane-tier2 — 第二梯队：协议页与能力解释详情三端可寻址

## 为什么

第一梯队（mobile-control-plane-tier1）把 `/tide` 与 `/abilities/board` 做成了三端可寻址的
独立只读页，分类表的「计划中」从 miniapp 27 / app 26 降到 25 / 25，老化候选仍是 0
（since=2026-12-30，阈值 14 天，到 2027-01-13 才会自动产候选）。

还剩 25 条路由 × 2 端 = 49 条「计划中」。其中两条是**审核阻塞项**，不是可继续排期的
"以后再说"：
- `/legal/terms` 与 `/legal/privacy`：小程序审核要求协议可见（S-miniapp-ship-ready A2
  四项自检之一），但小程序端至今没有协议页，分类表却把它们标成「计划中」；
- `/abilities/:abilityId`：能力解释页在 web 手机面已可读并自报 `data-page-state=ready`
  （能力结构化解释五语 5e9dc6b29d + 读面闭环 b4ad848ac0），小程序与原生侧没有对应详情页。

## 范围

- 小程序 `pages/legal/terms/index.tsx`、`pages/legal/privacy/index.tsx`：
  只读展示条款与隐私政策，`data-page-state` 三态；端点不可用时显示诚实错误态，不显示空白。
- 小程序 `pages/ability-detail/index.tsx` 与原生 `app/src/app/ability-detail.tsx`：
  按 abilityId 读同一份能力解释（结构、版本、状态、五语解释），三态契约；
  复用 `@platform/core` 的 `fetchAbilities` 与 `isControlPlaneUnavailable/Absent`。
- 两端 `app.config.ts` / expo-router 注册、`mobile-back` 栈空返回父级、真实入站导航：
  小程序从控制面下钻，原生从资源页与能力组合页下钻。
- 分类表把这三条路由（`/legal/terms`、`/legal/privacy`、`/abilities/:abilityId`）
  的 miniapp/app 改「已有」并填真实 ref，保证 `node scripts/mobile-parity-gate.mjs`
  verdict=pass、未分类 0。
- 单测与负例：协议页缺端点时不显示空白、能力详情页 503 ≠ 404、未知 abilityId 显示
  "未找到该能力"而非假数据；跑 `node --test test/mobile-*.test.mjs`。

## 故事

- story: `product-blueprints/mobile-clients.yaml#S-miniapp-ship-ready`
- story: `product-blueprints/mobile-clients.yaml#S-mobile-control-plane-read`

## 非目标

- 不做移动端文档编辑、能力安装/交易、机群编辑、工作台重配置 —— 这些明确留在桌面端。
- 不把 25 条剩余「计划中」一次性全改「已有」：每一条都必须有真实页面与真实入站导航。
