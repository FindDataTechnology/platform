# Proposal

## Why

谦面（facet）是供给域的公开正门（facet.finddatatech.cloud），但它的 web 壳没有设置面——`facet/web/src/App.tsx` 只有 intro/packs/catalog/docs/domains/mine/curate/studio/fleets 十一个视图。结果是三条用户配置断在三个不相干的地方：设备配对是一张 `facet/pairing.js` 里手写的裸 HTML 页（`/api/mp/bindcode`，无壳、无五语、无状态三态）；模型提供方（BYOK）只有 CLI（`facet provider` 写 `~/.facet/provider.json`，0600）；ACP 执行偏好（`~/.facet/harness.json`，`facet harness` 写）内嵌在 FleetsView 的看板卡片里。壹座 `FacetMarketConnectPanel.tsx` 的注释写着「pair by the bind code minted on **the facet market's settings page**」——那个页面并不存在，是跨域接线里只剩注释的一环。

## What Changes

- 新增谦面 web 设置面 `#/settings`（hash 路由，与既有视图同壳），首期三块：
  1. **设备配对（配对码）**：把 `pairing.js` 的裸 HTML 页面升级为壳内页面——同一 single-use 5 分钟码池、同一 `/api/mp/bindcode` 与 `/api/app/pair` 合同，二维码 + 倒计时 + 刷新 + 状态三态；裸 HTML 路由保留为兼容跳转（CLI 的 copy 面依赖它，不删）。
  2. **模型提供方（BYOK，浏览器本地）**：设置卡管理**浏览器本地**的 provider 凭证（localStorage），起托管会话时按 `facet-hosted-runtime` 已定的 BYOK 透传语义随请求送达（`POST /api/session` 的 `provider` 字段），**不落服务端库、不写日志**；卡片明示「本机 CLI 会话用 `facet provider`（`~/.facet/provider.json`），两者互不同步」，键只写不可读（掩码回显）、wgk- 拒收，与 CLI 同一校验规则。
  3. **执行偏好（ACP）**：把 FleetsView 里的 harness.json 偏好卡（`GET/POST /api/harness-prefs`）挪到设置面，FleetsView 保留深链入口；同一文件、同一校验。
- 头部账号控件加「设置」入口；未登录时设置面只渲染匿名可见块（配对页本身就需要登录——匿名访问渲染登录引导，与 `#/mine` 同门槛规则）。
- 五语（en/zh-CN/es/fr/ja）与 `scripts/check-locales.js` parity 硬门照旧；状态三态按 DESIGN.md 第 4 节。

**不做**：不新增服务端持久化（三块全部消费既有合同：`/api/mp/bindcode`、`/api/app/pair`、`/api/session` 的 provider 透传、`/api/harness-prefs`）；不做账号/通知/外观等壹座式全套设置，只收「谦面身份能配的三件事」；不做 CLI provider 文件与 web 本地凭证的同步（语义不同：一个是本机离线路径，一个是托管会话透传）。

## Capabilities

### New Capabilities

- `facet-settings-surface`: 谦面 web 的设置面——入口、三块（设备配对 / BYOK 提供方 / 执行偏好）的读写语义与诚实降级、与 CLI 同文件同校验的不变量、裸 HTML 兼容路由的保留。

### Modified Capabilities

无。

## Impact

- 代码：`facet/web/src/App.tsx`（新视图 + 账号菜单入口）、新增 `facet/web/src/SettingsView.tsx` 与三块子组件、`facet/pairing.js`（裸 HTML 改为跳转壳内地址，协议不变）、`facet/board-dispatch.js`（harness-prefs 合同不变，仅消费方位置变化）、`facet/index.js`（若加 `/api/provider` 最小 REST，复用 CLI 的 provider 校验函数，抽到共享模块）。
- 关联：壹座 `FacetMarketConnectPanel` 引用的「facet settings page」断链随本 change 接上（该面板本身不改）。
- i18n：`facet/web/src/i18n`（或复用 @/ 五语资源）新增 settings 键，`check-locales` 硬门。
- 验收：浏览器真身份跑通「配对码 → 壹座侧 FacetMarketConnectPanel 绑上」、BYOK「CLI 写 → web 读」「web 写 → CLI 读」两向一致、偏好卡在设置面与 `facet harness` 双向一致。
