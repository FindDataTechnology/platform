# Proposal: ship-miniprogram-inside-wechat-limit

## Why

微信小程序今天最大的上线风险是**它根本发不出去**，而 CI 看不见这件事：

- **单主包、无体积闸**：`miniapp/src/app.config.ts` 把 **58 个页面全注册在单一主包**（无 `subPackages`）。微信主包有 2 MB 硬限，而 `miniapp-ci.yml` 只有 lint/typecheck/单测/`verify-miniapp-zhiyu-pages.mjs` 产物闸，**没有任何体积判据**——主包超限在 CI 里是绿的。
- **注册了但到不了**：ERP 六套页集（ue/se/sp/cp/ops/entry）被注册进 `app.config.ts`，但实测从真实入口（chat/首页/命令面板）没有任何入站导航，只有页集内部页的「返回失败回退」引用它们。`ops`（餐饮运营台）与 `entry`（农业录入台）尤其明显——纯注册，无门户。这正是 `add-zhiyu-mobile-clients` 那条「注册页不可达=交付失败」纪律要抓的形态，只是没被扩展到这些页集。
- **从未真正上传**：仓内无 `miniprogram-ci`、无上传私钥 secret，所以谁也没法在真微信里扫码验收——只能在源码树里「看起来能构建」。

## What Changes

- **主包体积闸**：从构建产物 `dist/` 度量主包（排除 subPackages）压缩后字节，>2 MB 判红并点名最大贡献项；接入 `miniapp-ci.yml`。
- **业务页集拆独立分包**：ue/se/sp/cp/ops/entry 拆为 independent 分包，主包只留启动 + 核心（chat/login/bind-guide/share/cron/resources/command/inbox/zhiyu）。
- **可达性闸扩展**：把「注册页必须有真实入站 `navigateTo`」纪律从 zhiyu 两页扩到全部分包页；顺带修「注册了但到不了」的页集（至少给 ops/entry 一个门户入口，或明确从注册表移除）。
- **体验版上传**：新增 `miniprogram-ci upload` 作业，凭据就绪即传体验版并产出扫码验收入口；凭据缺失显式 `::notice` 跳过，不假绿。

## Capabilities

### New Capabilities

- `miniprogram-delivery`: 微信小程序的可发布形态——主包体积上限、业务分包划分、可达性、体验版上传机检通道。

## Impact

- `miniapp/src/app.config.ts`（分包）、`miniapp/config/index.ts`（如需）。
- 新增 `scripts/verify-miniapp-size.mjs`（或扩 `verify-miniapp-zhiyu-pages.mjs`）；`miniapp-ci.yml` 增加体积闸 + 上传作业。
- 修正「注册但不可达」的页集入口（改动 chat 或某门户页的入站导航）。
- 依赖：CI 侧 `npx miniprogram-ci`（不入运行依赖）。
- 外部前提：微信上传私钥 secret（用户一次性在微信后台生成）；缺失时上传 step 显式跳过。
