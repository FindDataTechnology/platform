# 验证记录 — mobile-control-plane-tier1

跑于 2026-12-31，仓根 `mobile-r4-wt`（分支 `mobile/r4-line`）。这一波由主会话直接实现
（ACP 车道两轮 blocked，见下），所有判据都在真落点上跑过。

## 交付

- 小程序：`miniapp/src/pages/tide/index.tsx`（潮汐看板：状态筛选 + 按页取数 + 加载更多）、
  `miniapp/src/pages/abilities-board/index.tsx`（能力组合：按域看声明与上线差额）；
  `miniapp/src/app.config.ts` 注册两页；控制面底部新增两条下钻入口。
- 原生：`app/src/app/tide.tsx`、`app/src/app/abilities-board.tsx`；
  资源页（`(tabs)/resources.tsx`）直达两条；`packages/core/src/lib/mobile-back.ts`
  两端都登记了「栈空时落回控制面」。
- 分类表：`/tide` 与 `/abilities/board` 的 miniapp/app 都从「计划中」改成「已有」并填真 ref。
- 样式：`miniapp/src/app.css` 新增 `.tb-*` / `.ab-*` / `.cp-drill`（全部 44px 命中区）。
- i18n：`app/src/i18n/{zh-CN,en}.json` 新增 `tide.*`（15 条 + statuses/verdicts 子表）与 `abilitiesBoard.*`（9 条）。

## 判据原文（全绿）

```
$ node openspec/changes/mobile-control-plane-tier1/acceptance/mobile-control-plane-tier1.mjs
PASS /tide 与 /abilities/board 四端分类=已有
PASS 四页存在、走内核归一化、原始时间戳不上屏、三态与错误分类齐全
PASS 两页在两端都有真实入站导航
PASS 负例：原始时间戳 / 绕开词条映射 / 丢失 503 语义均判红
PASS 三端对账门
PASS test/mobile-*.test.mjs
mobile-control-plane-tier1: ALL PASS
```

## 其他闸门

| 命令 | 结果 |
|---|---|
| `node scripts/mobile-parity-gate.mjs` | `routes=48 miniapp pages=63 app routes=16 classified=48 unclassified=0 verdict=pass` |
| `node scripts/verify-miniapp-zhiyu-pages.mjs`（真构建） | `✔ 63 registered pages ship (15 main / 48 in 6 subpackages)`，全路由可达 |
| `miniapp/node_modules/.bin/tsc -p miniapp/tsconfig.json --noEmit` | 0 错 |
| `node --test test/mobile-*.test.mjs` | 215 pass / 0 fail（含新增 `test/mobile-control-plane-tier1.test.mjs` 8 条） |
| `node --test test/mobile-back.test.mjs` | 13/13 |
| `node --test miniapp/src/pagesets/mounting.test.mjs` | 6/6 |
| `biome check`（新增/改动文件） | 0 error |

## 真闸门抓到的两个问题（都修了，不是绕过）

1. **注册 ≠ 可达**：`verify-miniapp-zhiyu-pages.mjs` 首次跑红
   `[不可达] pages/tide/index … [不可达] pages/abilities-board/index` —— 两页注册进 app.json
   却没有任何字面量门/页面集网格/drawer 门户指向它们。修法是在控制面底部加两条 44px 下钻入口
   （`mp-control-drill-tide` / `mp-control-drill-abilities-board`），重跑后 63 页全部可达。
2. **判据太钝**：原 acceptance 用 `/row\.updatedAt|row\.status|row\.gateVerdict/` 禁止原始字段，
   但「不认识的词原样显示」是诚实行为，`row.status` 出现在回退路径里是正确的。改成
   「原始 ISO 时间不得上屏（必须走 `updatedLabel`）+ 词条必须经 `tideBoardStatusKey`/
   `tideBoardVerdictKey` 映射且保留回退」，并给三类回归各写一条负例。

## 分类面变化

「计划中」从 miniapp 27 / app 26 降到 25 / 25 —— 这两条路由不再计入老化候选。

## 未做（如实）

- 真机截图/录屏：本机无模拟器与微信开发者工具；CI 侧由 `mobile-gates` 的视口门与
  `app-e2e` 的 artifact 提供（见 `ci-frontend-evidence-chain`）。
- 原生 `tsc`：本机没有 `app/node_modules`（React Native 依赖未安装），`tsc -p app/tsconfig.json`
  对既有文件也报 `Cannot find module 'react-native'` 一片；类型检查交 GitHub CI 的 app 构建。
- ACP 车道：`mobile-tier1` 波次两轮 blocked（`opening_only_no_deliverable` → 只回复不动文件），
  本轮由主会话直接落地；波次台账保留 blocked 记录，不伪造。
