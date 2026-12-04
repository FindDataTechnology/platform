# Proposal

## Why

「我的订阅」日期放大 1000 倍：后端存毫秒，前端按秒 `*1000`，渲染成约公元 5 万年 / Invalid Date。

- `gateway/packs.js` 的 `subscribed_at` 由 `now()`（`Date.now()` 毫秒）写入（schema `subscribed_at INTEGER`），读面 `SELECT ... s.subscribed_at AS subscribedAt` 原样返回。
- `web/src/lib/packs-api.ts:1229` 注释写「`subscribedAt`/`publishedAt` are epoch seconds」（错）。
- `facet/web/src/MineView.tsx:118` `new Date(s.subscribedAt * 1000).toLocaleDateString()` → 毫秒×1000。
- 旁证：公开 `/api/packs/<id>/versions` 的 `publishedAt=1796303521038`（13 位毫秒），与 subscribed_at 同源 `now()`。

这是新上线的「我的订阅」读面的单位错误（由 `fix-facet-subscription-ui-honest` 引入该 UI，非其目标缺口），任何用户打开即见错误日期。

## What Changes

- `MineView.tsx` 去掉 `* 1000`（按毫秒），或后端返回秒级（二选一，建议前端按毫秒）。
- 修正 `packs-api.ts` 的单位注释为毫秒。
- 全局排查 `subscribedAt`/`publishedAt` 的其它消费点，统一单位。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复订阅日期单位，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/web/src/MineView.tsx`、`web/src/lib/packs-api.ts`。
- 影响人群：所有看「我的订阅」的用户。

**Non-goals**：不改订阅写入逻辑（毫秒是既有约定）。
