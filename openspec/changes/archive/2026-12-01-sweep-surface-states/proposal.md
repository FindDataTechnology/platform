# Proposal

## Why

`unify-surface-shell` 已让旗舰面走壳层三态，但全站仍有面在用裸「加载中…」/裸空文案/`fallback={null}`：`DocumentsPage`(763)、`MemoryPage`(569)、`DomainsPage`(87)、`DomainDetailPage`(38)，以及 `FleetsPage` 两处懒抽屉 `Suspense fallback={null}`。加载时**空白或一行灰字**正是用户体感里"糙/丑"的常见来源。这是 `web-operate-states` 的收尾。

## What Changes

- 把上述面的加载/空/错统一到 `StatesKit`（Skeleton 同形 / EmptyState 带下一步 / ErrorState 可重试）。
- `FleetsPage` 两处 `fallback={null}` 改为同形 Skeleton（列表/抽屉骨架）。
- 裸「加载中」「暂无」文案替换为组件化三态；不引入新措辞体系（保留 i18n key）。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `web-operate-states`: 追加「三态收尾全覆盖」「禁止 fallback={null}」要求。

## Impact

- 代码：`DocumentsPage` / `MemoryPage` / `DomainsPage` / `DomainDetailPage` / `FleetsPage`（两处 fallback）。
- 规格：`web-operate-states` 追加；不改行为/数据。
- 风险低：纯呈现层，逐页可单测红绿。
