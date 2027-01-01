# 移动端真机视口验收报告（iPhone 13 (390×844, DPR 3, touch, zh-CN)）

> 由 `scripts/mobile-viewport-gate.mjs` 生成，勿手改。故事：`product-blueprints/mobile-clients.yaml#S-mobile-touch-and-perf-gate`。

- 生成时间：2026-12-31T19:12:20.051Z
- 来源 commit：`136c7f80807edb3fb23120c2e39359261cafa099`
- 被测入口：`http://127.0.0.1:4180`
- 系统配色：**深色**（深色是独立一跑：只把浅色跑绿，等于没测过夜间）
- 预算（按路由分级，见 scripts/mobile-budget-policy.json）：横向溢出 ≤ 0px · 独立控件 ≥ 44×44pt · LCP ≤ 2500ms · 初始 JS landing 1664KB · auth 1664KB · chat 1664KB · control-plane 1664KB
- 棘轮：对标基线（更新于 2026-12-31T15:20:15.164Z），容许增长 4.0KB（只吸收抖动，功能增长须重登基线）
- 结论：**PASS** — 11/11 页通过，0 条违规

## 汇总

| 指标 | 数量 |
|---|---|
| 页面数 | 11 |
| 通过 / 失败 | 11 / 0 |
| 横向溢出页 / 最坏溢出 | 0 / 0px |
| 小命中区页 / 过小控件数 | 0 / 0（共 500 个独立控件） |
| LCP 超预算页 | 0 |
| 初始 JS 超预算页 | 0 |
| 控制台报错页（原始 / 豁免后违规） | 11 / 0 |
| 页面状态（mobile-page-state/1） | 等到超时仍加载 0 页 · 停在错误态判红 0 页 · 错误态但有豁免兜底 1 页 · 未接契约 0 页 |
| 控制台豁免 | 登记 4 条，命中 3 条，**未命中（可清理）：loopback-ws-root-200**；门的回声（被拦外链 11 / 已豁免 4xx 11） |

## 逐页结果

| # | 路径 | 状态 | 页面态（等就绪 ms） | 溢出 px | 过小控件/控件数 | LCP ms | 初始 JS KB | 底色（亮度） | 结论 | 截图 |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `/` | PASS | ready · 1ms | 0 | 0/21 | 368 | 1517.0 | oklch(0.16 0 0)（0.16） | 通过 | `viewport-audit-dark-dark-01-root.png` |
| 2 | `/login` | PASS | ready · 2ms | 0 | 0/21 | 180 | 1517.0 | oklch(0.16 0 0)（0.16） | 通过 | `viewport-audit-dark-dark-02-login.png` |
| 3 | `/chat` | PASS | ready · 2ms | 0 | 0/24 | 164 | 1486.8 | oklch(0.19 0 0)（0.19） | 通过 | `viewport-audit-dark-dark-03-chat.png` |
| 4 | `/inbox` | PASS | ready · 1ms | 0 | 0/12 | 448 | 1505.1 | oklch(0.16 0 0)（0.16） | 通过 | `viewport-audit-dark-dark-04-inbox.png` |
| 5 | `/settings` | PASS | ready · 6ms | 0 | 0/50 | 152 | 1489.7 | oklch(0.16 0 0)（0.16） | 通过 | `viewport-audit-dark-dark-05-settings.png` |
| 6 | `/fleet` | PASS | ready · 1ms | 0 | 0/6 | 416 | 1498.9 | oklch(0.16 0 0)（0.16） | 通过 | `viewport-audit-dark-dark-06-fleet.png` |
| 7 | `/projects` | PASS | ready · 2ms | 0 | 0/9 | 428 | 1508.3 | oklch(0.16 0 0)（0.16） | 通过 | `viewport-audit-dark-dark-07-projects.png` |
| 8 | `/machines` | PASS | ready · 1ms | 0 | 0/8 | 412 | 1543.5 | oklch(0.16 0 0)（0.16） | 通过 | `viewport-audit-dark-dark-08-machines.png` |
| 9 | `/abilities` | PASS | error（豁免） · 1ms | 0 | 0/296 | 504 | 1562.7 | oklch(0.16 0 0)（0.16） | 通过 | `viewport-audit-dark-dark-09-abilities.png` |
| 10 | `/domains` | PASS | ready · 2ms | 0 | 0/47 | 476 | 1497.1 | oklch(0.16 0 0)（0.16） | 通过 | `viewport-audit-dark-dark-10-domains.png` |
| 11 | `/tide` | PASS | ready · 1ms | 0 | 0/6 | 432 | 1651.5 | oklch(0.16 0 0)（0.16） | 通过 | `viewport-audit-dark-dark-11-tide.png` |

## 复跑

```bash
node scripts/mobile-viewport-gate.mjs --base http://127.0.0.1:4180 --paths /,/login,/chat,/inbox,/settings,/fleet,/projects,/machines,/abilities,/domains,/tide --out evidence/mobile-audit/out --name viewport-audit-dark --scheme dark
node --test test/mobile-viewport-budget-policy.test.mjs test/mobile-page-state.test.mjs test/mobile-console-verdict.test.mjs test/mobile-dark.test.mjs
```
