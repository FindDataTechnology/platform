## Why

词元生产侧已经把峰谷价与观测吞吐发布出来了，**壹座一个字段都没读**。

三处实证（2026-11-14，均在 `gitee/main` 与生产上核过）：

- 生产者**已出片**：生产 `sub2api` 跑 `ccr.ccs.tencentyun.com/finddata/sub2api:sha-82a93f9`，
  pod 内 `/app/sub2api` 二进制 grep `next_offpeak_start` 与 `sustainable_rps` **各命中 1 次**。
- 生产者**返回有料**：真机 `GET /v1/ciyuan/capabilities`（`LLM_API_KEY`，HTTP 200）返回
  `pricing = {peak:false, multiplier:1, next_offpeak_start:"2026-11-14T12:05:00Z",
  next_offpeak_end:"2026-11-16T01:00:00Z", timezone:"UTC", source:"deepseek_peak_multiplier + group_peak_rate",
  advisory:true}` 与 `capacity = {model:"deepseek-v4.1-flash", sustainable_rps:0.3475,
  error_ratio:0.0417, sample_active_minutes:3964, confidence:"high", source:"observed_usage_logs_3d",
  advisory:true}`，`models.serving` 85 个。
- 消费方**整块丢弃**：`lib/ciyuan-capabilities.js:fetchCapabilities` 归一化后只留
  `schema/generatedAt/probed/serving/permittedOnly/lanes/media/limits`，
  `server/routes/ciyuan-account.js:readEntitlement` 只读其中 `limits`/`lanes`/`serving` 计数。
  `pricing` 与 `capacity` 在**唯一会展示快照事实的那条路**上从来没有走出去。

契约本身早就允许这么做：`ciyuan-capability-endpoint` 的可依赖字段表里有
`pricing.peak / pricing.multiplier / pricing.next_offpeak_*` 与 `capacity.*` 两行，
并规定了用途边界。**所以缺的不是语义，是那一跳实现。**

代价是具体的：设置页的词元卡片至今回答不了两个用户真会问的问题——
「现在跑贵不贵、什么时候便宜」与「我这把 key 实测能扛多少、失败率多高」。
这正是「加强萬星词元与壹座联系」最直接的一环：生产者把自家经济学摊开了，平台侧没接。

## What Changes

- `lib/ciyuan-capabilities.js`：把 `pricing` 与顶层 `capacity` 归一化后带出，沿用本模块既有纪律
  （任一字段不可信 ⇒ 整块 `null`；字段缺失 ⇒ `null`，不折 0、不抛错）。新增纯函数
  `offpeakAdvisory(pricing)`，把「已在低谷」与「下次低谷在 T」区分开——**生产者语义**：
  已在低谷时 `next_offpeak_start` 给的是**当前**窗口起点（`capabilities_pricing.go` 注释原文：
  「调用方的问题是『什么时候能便宜地跑』，答案就是『现在，直到 X 点』」），直接读字面会写成
  「下次低谷 12:05」，而那一刻就是现在。
- `server/routes/ciyuan-account.js`：`readEntitlement` 透出两个字段；`unavailableReason`
  仍只在「三样都没数据」时给，不因新增字段改变原有三分类。
- `web/src/components/extensions/CiyuanAccountConnectPanel.tsx` + 5 个语种包：卡片多两行
  （峰谷一句、吞吐一句），`null` 显示为「无数据」而非 0。
- **不做闸门**：两个字段都带 `advisory: true`，且契约 D3 与模块注释都已定「展示性事实不参与
  调度决策」。把它们做成调用前置门会产生「快照读不到 ⇒ 拒服务」的假故障。
- 不动生产者、不动 `ciyuan-capability-endpoint` 契约、不动任何计费或调度路径。

## Capabilities

### New Capabilities

- `ciyuan-pricing-capacity-surface`：壹座侧展示 `pricing` / `capacity` 的语义义务——
  区分「已在低谷」与「下次低谷」、`null` 不得显示为 0、不得作为准入闸门、旧版词元缺字段时静默省略。

### Modified Capabilities

（无——`ciyuan-capability-endpoint` 已授权这两行字段，本次只是实现；不新增也不改其推断禁令）

## Impact

- 代码：`lib/ciyuan-capabilities.js`、`server/routes/ciyuan-account.js`、
  `web/src/components/extensions/CiyuanAccountConnectPanel.tsx`、
  `packages/core/src/api/extensions-api.ts`、5 个 `web/src/locales/*/common.json`。
- 测试：`scripts/test-ciyuan-capabilities.mjs`、`scripts/test-ciyuan-account.mjs`。
- 运行时：无新增上游调用（沿用同一次 `fetchCapabilities`）、无迁移、无新增环境变量。
- 风险：旧版词元（无这两字段）⇒ 两行不显示，卡片其余部分不受影响；
  峰谷窗口边界可能刚好跨过（生产端已声明 `advisory: true`，文案按建议口吻而非承诺）。
