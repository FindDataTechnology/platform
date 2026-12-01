# Design

## Context

`StatesKit`（Skeleton/SkeletonList/EmptyState/ErrorState）已存在并被约 20 个文件消费；剩余面仍是裸状态。`FleetsPage` 懒抽屉用 `fallback={null}`。

## Goals / Non-Goals

**Goals:** 4 页 + 2 处 fallback 全部走 StatesKit；同形骨架、空态给下一步、错误可重试。

**Non-Goals:** 不改这些面的数据流/布局；不重写文案体系（沿用既有 i18n key）。

## Decisions

- **D1 同形原则。** Skeleton 匹配真实内容形状（列表→SkeletonList；详情→对应骨架），不放大方块。
- **D2 空态给路。** EmptyState 必带 action 或引导；终态过滤空可无 action。
- **D3 懒载不留白。** `fallback={null}` → 抽屉/列表同形 Skeleton，治加载隐形。
- **D4 错误不炸视图。** 用 ErrorState（可重试），不清空已渲染内容。

## Risks / Trade-offs

- **小面过度设计**（38 行 DomainDetail）→ 用最小 Skeleton，不铺满。
- **既有 i18n key 复用** → 仅换承载组件，不动键名，避免文案回归。
