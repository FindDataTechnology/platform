# Proposal

## Why

谦面「订阅」是只写不读：订阅成功却渲染成红色报错，且没有任何「已订阅」状态可查。

- `SubscribeCard.subscribe()` 先 `subscribePack`（成功记录）再 `installPack`（`PackDetailPage.tsx:918-941`）；`installPack` 打到 `/api/mypacks/install`，谦面一律 **501** `INSTALL_IS_A_BASE_SURFACE`（真机 `curl https://facet.finddatatech.cloud/api/mypacks` → 501）。该 501 被 `catch` 落进 `setError(authErrorMessage(t,e))`，以 `text-destructive` 红字渲染（`PackDetailPage.tsx:970`）。结果：订阅其实已成功，用户看到的是一条红色错误，按钮仍是「订阅」可再点；刷新即丢失全部反馈。
- `facet/web` 无任何「我的订阅/已订阅」读面（仅 `api/packs/subscriptions/updates` 供壹座舰队板用），订阅对谦面用户完全不可见。
- `facet/index.js:146-153` 的 501 文案本意是「订阅已记录。安装到运行时请在壹座内完成…」——**诚实文案却被异常流吞掉**，变成了红错。

## What Changes

1. **区分 501 语义**：`installPack` 的 501 `INSTALL_IS_A_BASE_SURFACE` 是「订阅已记录、安装请去壹座」的**诚实降级**，不是错误。前端区分该 code：不 `setError`，而是 `setNotice`（中性/成功提示）并把按钮置为「已订阅」或「去壹座安装」。
2. **补「已订阅」读面**：在 `MineView` / 详情页增加「我的订阅」列表，读 `/api/packs/subscriptions/updates`（或新增只读端点），显示已订阅 pack 与版本。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `facet-web` / `pack-installation` 的诚实降级需求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/web/src/components/packs/PackDetailPage.tsx`（区分 501、显示「已订阅」态）。
- `facet/web/src/MineView.tsx`（新增「我的订阅」区块）。
- `facet/web/src/lib/packs-api.ts`（区分 501 code）。

影响人群：所有在谦面登录后点「订阅」的用户。
