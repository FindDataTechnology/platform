# Design

## Context

见 proposal.md 的 Why。三件影响写法的事：

1. **302 由边缘实现，不在 registry 进程里**：cheap1 的 `/etc/caddy/Caddyfile` 中
   `@anonymousRoot` 匹配 `path /` + `GET/HEAD` + 不含 `mcp_gateway_session` cookie，
   命中后 `redir https://agent.finddatatech.cloud/?species=mcp 302`。Caddy 的注释已写明
   为什么不用 WAF 的 `sl-session`——它对每个访客都发。
2. **`/api/public/summary` 有实现但不在生产镜像**：`registry/api/public_record_routes.py`
   在 fork 的 `fd-product-home` 分支上有该路由，生产镜像 `sha-1a78ace` 不含。
3. **品牌串目前两个都没用上**：`/login` 是 SPA 外壳，`<title>` 来自
   `registry/static/index.html`，仍是上游默认 `AI Gateway & Registry`。

## Goals / Non-Goals

**Goals:**
- spec 与现网一致，使「按 spec 验收」等于「按现网验收」
- 客户面品牌串与 v5 词表合流，上游默认串消失

**Non-Goals:**
- 不改 Caddy（302 已正确，只是没写进规格）
- 不复活落地页，也不复活 `/api/public/summary`
- 不动管理面（管理员看到的字符串）

## Decisions

**D1：规格向现网靠，而不是实现落地页。**
落地页是一份会过期的静态文案，而 302 直接把访客送到真目录。实现落地页要多一份部署期资产、
多一条内容新鲜度问题；退役它零成本。替代方案（恢复 fd-1.4.0 落地页）被否：那会把刚在
`supply-machine-faces-refresh` 里修好的「目录即门面」重新拆成两处。

**D2：`/api/public/summary` 直接删需求，不补实现。**
它唯一的消费者是落地页。公开摘要的职责已由素材广场的 `catalog.json` 承担，后者有 provenance
与物种计数，比一个 registry 端点的聚合值信息量大。留着一份「规格声称、现网不存在的路由」
比删掉更危险。

**D3：品牌串的 MODIFIED 保留原需求标题。**
校验器按逐字标题匹配主 spec（实测：改标题后 `--strict` 只给 INFO，**归档时才拒绝**）。
标题沿用「客户可达面品牌为壹座·Packs」，正文改为 v5 词表并加「上游默认串不得出现」。
这样归档不会临门失败，也不需要先改主 spec 再改 delta。

**D4：登录页标题的落地在 registry fork，不在本仓。**
本仓出规格与验收口径；改 `registry/static/index.html` 与五语 i18n 是 fork 仓的提交，
出片走 registry 自己的镜像线（`mcp-registry:sha-*`）。本 change 不承诺镜像版本。

## Risks / Trade-offs

- **[删掉三条需求后 `registry-product-home` 只剩两条]** → 该能力仍成立：它现在只回答
  「访客从哪进来」与「客户面叫什么」，边界更清。
- **[`native-lexicon` 与 `registry-product-home` 对同一品牌串各写一遍]** → 两者分工是
  词表 vs 该面落地；native-lexicon 那句「registry 落地页的品牌串…登记为后续项」要改成
  「已由 registry-product-home 承载」，避免第二次分叉。
- **[spec 改了但 fork 没滚镜像]** → 验收口径写「抓 HTML 不含上游串」，未滚之前该判据红，
  这是诚实的红，不是假绿。

## Migration Plan

1. 本仓只出规格（spec + delta），无生产变更；
2. fork 仓改标题与 i18n → 走 registry 出片线 → 现网抓 HTML 验不含 `AI Gateway & Registry`；
3. 回滚：fork 回退提交并重滚镜像；本仓 spec 不受影响（它描述的是目标态）。

## Open Questions

- 管理面是否也应同步品牌？现在 `registry-product-home` 明确「管理面保持既有设计」，
  本 change 沿用该边界。
