# Proposal: wire-pageset-entries-and-mounting-gate

## Why

`openspec/specs/erp-pageset-hosting/spec.md` 的「按租户授权组合装载且未授权不可见」要求写明：**入口据此渲染**，授权追加后「该页面集入口出现」。但对着 `miniapp/` 源码核，这条入口渲染**从未在真实入口实现**：

- 六套页集（ue/se/sp/cp/ops/entry）全部注册进 `app.config.ts`，但**从登录后的真实入口（drawer / chat 首页）没有任何导航到任一页集首页**。`ue/se/sp/cp/home` 只渲染自己页集内部的入口，而「进入这四套首页」本身没有入站——是**断链**：页面集内部有人，外部无人。
- `ops`（餐饮运营台 `restaurant.ops`）与 `entry`（农业录入台 `agriculture.entry`）连页集自身的 `useVisiblePagesets` 入口都只有页内回退引用，外部完全无门户。
- 归档 change `add-erp-miniapp-pagesets` 的验收全是单元测试/直驱组件级别（tsc/biome/build/单测、逐页 API 对账），**没有任何一条断言「授权后从入口能点到页面集」**，也没有端到端验证「登录 → drawer → 页面集」。所以 spec 要求「入口出现」与代码事实「没有入口」之间的落差，一路绿到了归档。

- 附带：**守卫自己漏掉了两套页集**。`miniapp/src/pagesets/mounting.ts` 的 `DEFAULT_SURFACES = ["ue","se","sp","cp"]`，漏了 `ops`/`entry`；而 `mounting.test.mjs` 用 `["ue","se","sp","cp","ops","entry"]` 传参——即「注册↔落盘一致性」闸对 ops/entry 的**孤儿页反向检查静默不生效**。这恰是 `judge-domain-must-not-narrow-beneath-its-name` 的形态：判据名称声称覆盖全部页集，求值域却窄了。

## What Changes

- **在真实入口渲染页集门户**：登录后 drawer（或 chat 首页）按 `useVisiblePagesets()` 渲染各页集入口，未授权页集不渲染（沿用既有 fail-closed 授权语义）。
- **把入口渲染纳入 spec 与测试**：`erp-pageset-hosting` 的「入口据此渲染」补上可机检判据（授权→入口出现→可导航到首页；未授权→无入口且直入被守卫拦）。
- **修 `mounting.ts` 的域收窄**：`DEFAULT_SURFACES` 去硬编码，改为从 registry 推导全部页集（含 ops/entry），并让闸输出其求值域；`mounting.test.mjs` 的红/绿与之一致。
- **端到端断链收口**：给六套页集一个真实入口（内部页集保留页内入口），二选一不混用——要么在 drawer 加「业务台」组，要么在 chat 首页加页集网格。

## Capabilities

### Modified Capabilities

- `erp-pageset-hosting`: 「入口据此渲染」从「组件存在但无入口」变为「真实入口可点达且被测试钉住」；判据域覆盖全部页集不静默收窄。

## Impact

- `miniapp/src/components/HistoryDrawer.tsx` 或 `miniapp/src/pages/chat/index.tsx`：新增页集门户渲染点（按授权）。
- `miniapp/src/pagesets/mounting.ts`：`DEFAULT_SURFACES` 改为 registry 推导。
- `miniapp/src/pagesets/mounting.test.mjs`、新增入口渲染测试。
- 与 `ship-miniprogram-inside-wechat-limit` 的边界：那条 change 管**体积/分包/上传/全注册页可达闸**；本条 change 管**页集入口的真实渲染 + 守卫域收窄**。两者都碰「可达性」，但判据不同（那条是「注册页有入站导航串」，本条是「登录后按授权真正渲染入口并可点达」）；实施时先落本条（补入口），再把那条的可达闸接上——顺序见 design。
