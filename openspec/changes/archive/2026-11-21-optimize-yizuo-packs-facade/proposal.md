# Proposal

## Why

registry（`mcp.finddatatech.cloud`）的产品门面有三份互相打架的真源，现网哪一份都不是：

```
spec registry-product-home     匿名 / = 落地页 200；客户面品牌 = 壹座·Packs
spec native-lexicon v5         品牌 = 壹座·智能体素材广场（并写明 Packs 串零渲染点）
现网实测（2026-11-20）         匿名 / = 302 → agent.finddatatech.cloud/?species=mcp
                               /login <title> = "AI Gateway & Registry"（上游默认）
                               /api/public/summary = 404
```

第三行不是漂移事故，是产品决定：访客被直接送到真目录，而不是一份会天天过期的落地页。
但 spec 还写着落地页 200，于是「按 spec 验收」和「按现网验收」会得出相反结论。

品牌串的两份主 spec 同样互斥，而现网两个都没用上——`/login` 至今是上游默认标题。

`/api/public/summary` 这条路由只存在于 spec：fork 里 `registry/api/public_record_routes.py`
有实现，但生产镜像 `sha-1a78ace` 不含它（该路由在另一条分支上）。spec 声称的能力在现网不存在。

## What Changes

- **`registry-product-home` 的门面需求按现网重写**：匿名根路径 302 是产品决定，写进规格；
  落地页需求（200 + 部署期资产解耦）退役——它从未在生产生效且与 302 互斥。
- **`/api/public/summary` 退役**：从 spec 中删除该需求。不复活实现——它要服务的落地页已经
  不存在，而公开摘要的活数据面由广场的 `catalog.json` 承担。
- **客户面品牌串统一**：登录页、控制台壳、页头、标签页标题一律用 v5 词表的
  「壹座·智能体素材广场 / Yizuo Agent Materials Plaza」，与 `native-lexicon` 对齐；
  上游默认串（AI Gateway & Registry / AI Gateway & Registry 的 meta description）必须消失。
- **门面的匿名分流写清楚判据**：以 registry 会话 cookie 而非 WAF 会话 cookie 判定；
  协议端点、控制台深链、`/api/*` 的既有鉴权行为不变。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `registry-product-home`: 匿名根路径由「落地页 200」改为「302 到素材广场」；`/api/public/summary`
  需求删除；品牌串改为 v5 词表。
- `native-lexicon`: 品牌串的渲染面从「仅本仓」扩到「含 registry 客户可达面」，与
  `registry-product-home` 的措辞合流（目前它把 registry 落地页的品牌串记为「登记在案的后续项」）。

## Impact

- `paas/openspec/specs/registry-product-home/spec.md`（4 条需求：2 改 1 删 1 留）
- `paas/openspec/specs/native-lexicon/spec.md`（品牌串渲染面一句话）
- 实现面在 registry fork 仓（`~/code/mcp-gateway-registry`，分支 `fd-product-home`）：
  控制台 `index.html` 与登录页的标题/描述、i18n 五语文案
- 门面的 302 由 cheap1 的 Caddy 实现（`/etc/caddy/Caddyfile` 的 `@anonymousRoot` 块），
  本 change 只把它写进规格，不改 Caddy
