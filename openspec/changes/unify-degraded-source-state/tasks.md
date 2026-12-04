# Tasks

## 1. 共用原语 UnavailableState

- [ ] 1.1 `web/src/components/ui/states-kit.tsx` 新增 `UnavailableState({ title?, hint?, reason?, onRetry?, retryLabel?, asOf?, staleContent?, icon?, className? })`，与 `EmptyState/ErrorState` 同视觉族、同 props 习惯；`staleContent` 槽用于承载 last-good（存在时仍可见）。
- [ ] 1.2 语义自证（注释 + 单测）：该组件只用于「不可得」，UI 文案 MUST 明示「读不到 ≠ 空/未接」；不得渲染成数值 0。
- [ ] 1.3 单测：渲染含 reason/asOf/staleContent/retry 四要素的变体。

## 2. 统一四态 locale 键

- [ ] 2.1 `web/src/locales/{zh-CN,en,es,fr,ja}/common.json` 增 `state.loading.* / state.empty.* / state.error.* / state.unavailable.*`（title/hint/retry/asOf 等），五语齐全。
- [ ] 2.2 `check-locales` 通过；无裸键。

## 3. design-lint 规则族

- [ ] 3.1 `scripts/design-lint.mjs` 增规则：检测「不可得语义未走 StatesKit」模式（例：`err ? ... 共 0 个`、`unreachable ... 未接/未配置`、自建 `SourceError`/`stale-notice` 平行组件）。纳入 `RULES`。
- [ ] 3.2 `scripts/design-lint-baseline.json` 以现有违规建基线（存量放行、新债阻断）；`scripts/test-design-lint.mjs` 补该规则的命中/基线收紧用例。

## 4. 迁移已识别的平行实现（基线收紧）

- [ ] 4.1 `web/src/components/fleet/TeamsOverviewBoard.tsx`：自建 `SourceError` + `abnormalUnknown` 迁到 `UnavailableState`（含 `asOf`）。
- [ ] 4.2 万星 `CatalogView`（若在 paas 无关仓则另记，跨仓在 fd-wanxing 处理）：`catalog-total` 在 `err` 时改 `UnavailableState`/隐藏计数，不显「共 0 个」。
- [ ] 4.3 市场面（`AgentMarketPage`）：与 [[distinguish-market-transient-from-unconnected]] 合并——`packMarketplace` 未知态走 `UnavailableState`。
- [ ] 4.4 每迁一处 `--update-baseline` 收紧对应计数，确认不回弹。

## 5. 验收

- [ ] 5.1 真机 ego：构造一个源不可读场景（如限速/断源）→ 面显示「读不到，非空」，带 last-good `asOf` 与重试；**不**出现 0/暂无/未接。
- [ ] 5.2 负例：源可读空集 → `EmptyState`（区分于不可得）。
- [ ] 5.3 `node --test scripts/test-design-lint.mjs` 与 web 单测绿；五语 check-locales 绿。
- [ ] 5.4 回归：既有 Skeleton/EmptyState/ErrorState 行为不变。
