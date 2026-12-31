# 移动端真机视口验收报告（iPhone 13 (390×844, DPR 3, touch, zh-CN)）

> 由 `scripts/mobile-viewport-gate.mjs` 生成，勿手改。故事：`product-blueprints/mobile-clients.yaml#S-mobile-touch-and-perf-gate`。

- 生成时间：2026-12-31T04:57:05.511Z
- 来源 commit：`fb86327d63579ed4da6ff94b99b857df18674a8d`
- 被测入口：`https://platform.finddatatech.cloud`
- 系统配色：**浅色**（深色是独立一跑：只把浅色跑绿，等于没测过夜间）
- 预算（按路由分级，见 scripts/mobile-budget-policy.json）：横向溢出 ≤ 0px · 独立控件 ≥ 44×44pt · LCP ≤ 2500ms · 初始 JS landing 1664KB · auth 1664KB · chat 1664KB · control-plane 1664KB
- 结论：**PASS** — 11/11 页通过，0 条违规

## 汇总

| 指标 | 数量 |
|---|---|
| 页面数 | 11 |
| 通过 / 失败 | 11 / 0 |
| 横向溢出页 / 最坏溢出 | 0 / 0px |
| 小命中区页 / 过小控件数 | 0 / 0（共 88 个独立控件） |
| LCP 超预算页 | 0 |
| 初始 JS 超预算页 | 0 |
| 控制台报错页（原始 / 豁免后违规） | 0 / 0 |
| 页面状态（mobile-page-state/1） | 等到超时仍加载 0 页 · 停在错误态判红 0 页 · 错误态但有豁免兜底 0 页 · 未接契约 0 页 |
| 控制台豁免 | 登记 3 条，命中 0 条，**未命中（可清理）：loopback-old-release-get-404、loopback-old-release-warm-404、loopback-ws-root-200**；门的回声（被拦外链 0 / 已豁免 4xx 0） |

## 逐页结果

| # | 路径 | 状态 | 页面态（等就绪 ms） | 溢出 px | 过小控件/控件数 | LCP ms | 初始 JS KB | 底色（亮度） | 结论 | 截图 |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `/` | PASS | ready · 2ms | 0 | 0/8 | 1200 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-01-root.png` |
| 2 | `/login` | PASS | ready · 1ms | 0 | 0/8 | 220 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-02-login.png` |
| 3 | `/chat` | PASS | ready · 1ms | 0 | 0/8 | 192 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-03-chat.png` |
| 4 | `/inbox` | PASS | ready · 0ms | 0 | 0/8 | 192 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-04-inbox.png` |
| 5 | `/settings` | PASS | ready · 1ms | 0 | 0/8 | 180 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-05-settings.png` |
| 6 | `/fleet` | PASS | ready · 0ms | 0 | 0/8 | 180 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-06-fleet.png` |
| 7 | `/projects` | PASS | ready · 1ms | 0 | 0/8 | 200 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-07-projects.png` |
| 8 | `/machines` | PASS | ready · 1ms | 0 | 0/8 | 196 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-08-machines.png` |
| 9 | `/abilities` | PASS | ready · 1ms | 0 | 0/8 | 204 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-09-abilities.png` |
| 10 | `/domains` | PASS | ready · 3ms | 0 | 0/8 | 192 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-10-domains.png` |
| 11 | `/tide` | PASS | ready · 26ms | 0 | 0/8 | 232 | 1474.7 | oklch(0.98 0 0)（0.98） | 通过 | `prod-38eb4f8-11-tide.png` |

## 复跑

```bash
node scripts/mobile-viewport-gate.mjs --base https://platform.finddatatech.cloud --paths /,/login,/chat,/inbox,/settings,/fleet,/projects,/machines,/abilities,/domains,/tide --out evidence/mobile-audit/out
node --test scripts/test-mobile-viewport-gate.mjs
node scripts/mobile-viewport-gate-selftest.mjs --out evidence/mobile-audit/out
```
