# Tasks

## 1. 共用原语 UnavailableState

- [x] 1.1 `web/src/components/ui/states-kit.tsx` 新增 `UnavailableState({ title?, hint?, reason?, onRetry?, retryLabel?, asOf?, staleContent?, icon?, className?, ...props })`，与 `EmptyState/ErrorState` 同视觉族、同 props 习惯；`staleContent` 槽用于承载 last-good（存在时仍可见）。虚线边框 + 中性图标与 ErrorState（红）/ EmptyState（实线）区分。
- [x] 1.2 语义自证（注释 + 单测）：该组件只用于「不可得」，UI 文案 MUST 明示「读不到 ≠ 空/未接」；不得渲染成数值 0。
- [x] 1.3 单测：`scripts/test-states-kit.mjs` 以源码契约测试覆盖 reason/asOf/staleContent/retry 四要素（本包无 DOM runner，沿用纯模块/源码契约测试先例）。

## 2. 统一四态 locale 键

- [x] 2.1 `web/src/locales/{zh-CN,en,es,fr,ja}/common.json` 增 `state.loading/empty/error/unavailable.*` + `state.unknown`，五语齐全。
- [x] 2.2 `check-locales` 通过；无裸键。

## 3. design-lint 规则族

- [x] 3.1 `scripts/design-lint.mjs` 增 `unavailable-bypass-stateskit`：检测自建 `SourceError`/`StaleNotice` 平行组件、字面 `共 0 个`、错误/不可达分支得出「暂无/未接/未配置」。
- [x] 3.2 `scripts/design-lint-baseline.json` 已按当前树重建（存量放行、新债阻断）；`scripts/test-design-lint.mjs` 补命中与合规用例；`--fixture` 负例实测判红。

## 4. 迁移已识别的平行实现（基线收紧）

- [x] 4.1 `web/src/components/fleet/TeamsOverviewBoard.tsx`：自建 `SourceError` 删除，三处（跨线花费/formation/团队卡）改 `UnavailableState`，`data-testid` 原样保留。
- [~] 4.2 万星 `CatalogView`：**不在 paas 仓**（`fd-wanxing` 独立仓；paas 仅 facet 目录，无 `catalog-total`/`stale-notice`）。跨仓在 fd-wanxing 处理。
- [~] 4.3 市场面（`AgentMarketPage`）：**已证伪**——该面已按 `configLoaded` 门控：读不到配置时渲染 loading 态并重试，只有 `configLoaded=true && packMarketplace=false` 才显「本部署未启用市场」，后者是已读到的终态事实，不是不可得。无需迁到 `UnavailableState`（迁了反而会把终态误标为不可得）。
- [x] 4.4 迁移后重跑 `--update-baseline`，对应计数下降/清零，不回弹。

## 5. 验收

- [~] 5.1 真机 ego：本 worktree 无运行态（8GB 机禁本地 build），未取证；由源码契约 + lint 负例（fixture 判红）覆盖语义。
- [x] 5.2 负例：`UnavailableState` 源码断言不渲染裸 0/暂无/未接；可读空集仍走 `EmptyState`。
- [x] 5.3 `node --test scripts/test-design-lint.mjs scripts/test-states-kit.mjs` 绿；五语 `check-locales` 绿；`design-lint` 全树无新债。
- [x] 5.4 回归：既有 Skeleton/EmptyState/ErrorState 未改动；`test-status-tokens`/`test-palette-contrast` 绿。
