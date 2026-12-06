# Design

## Context

见 proposal。约束：萬星独立仓/镜像；线路站点各自出片；law-bench 真源是 `law-bench-internal`（公开 `law-bench` 是旧镜像）；智语访客同仓但自有 SSE。

## Goals / Non-Goals

**Goals:** 一个发布版 ChatKit + 四个 adapter；所有外窗同形；loader 不动；主题注入。
**Non-Goals:** 统一各线身份/额度后端；替换 Chatwoot 人台；把 IM 通道变成窗口。

## Decisions

### D1 发布 React chat-kit
从 `web/src/components/chat-kit` 抽出与宿主无关的呈现 + controller；依赖仅 React、tailwind-merge/clsx、lucide。宿主注入 controller、i18n、theme、WindowSession。

### D2 四个 adapter
WS、A2A、room-SSE、AG-UI；adapter 只做帧投影，不做字节解析。

### D3 WindowSession 不猜身份
额度不可得显式显示不可用；未知身份按匿名并标明。

### D4 萬星作为外窗宿主
loader 不变；EmbedView/ChatView 用 ChatKit；线路站点删副本；law-bench 保留 CopilotKit runtime，UI 换 ChatKit（AG-UI adapter）。

### D5 主题
语义 token 注入；删除 `?mode=dark`/藏青默认。

## Risks

- 跨仓版本漂移 → 版本锁 + 漂移门。
- 访客额度/身份差异 → 只统一窗口层。
- law-bench 公开镜陈旧 → 只改 internal。

## Migration Plan

P0 抽包发布；P1 萬星+线路站点；P2 智语访客；P3 law-bench/ERP；P4 试用与主题门。每步保留旧实现到 parity。
