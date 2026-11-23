# Proposal

## Why

`monitoring` 与 `acceptance` 是本包在**安装时声明的契约**——「什么算异常、什么时候升级」与「装完怎么算成功」。它们现在只在市场详情页出现（overhaul-pack-detail-presentation 刚接上，11/100 在架包声明了）。但真正需要它们的人是**已经建队、正在看运行状态的 owner**：他打开团队控制台是为了判断「这队现在正常吗」，而「正常」的定义就写在这两份声明里。

现在控制台页只呈现**即时读数**（跑了几轮、报了几次、花了多少钱），没有一处告诉你「按这个队自己声明的标准，现在算不算异常」。owner 必须回市场详情页翻。

## What Changes

- 团队控制台页（`ConsoleBody`，两个宿主共用：壹座 `/fleets` 与谦面 `/t/<slug>`）新增一个**「本队声明的契约」区**，呈现该队来源包声明的 `acceptance[]` 与 `monitoring`。
- 该区**不进入 console 块闭集**（`lib/console-blocks-spec.js`）。理由：闭集里的六个块全是运行时读数推导（team/stream/kpi/decisions/spend/orchestration），它们的语义是「现在发生了什么」；acceptance/monitoring 是静态声明（「装的时候定了什么规矩」）。把声明伪装成读数块，会让「这一块的数据从哪来」这个问题有两个答案。
- 契约区的数据来自 `GET /api/fleets/:id/console` 的响应新增字段 `contract`（服务端从该队来源包的 installed manifest 读取，与 console 声明同一条 `sourceTemplate.packId` 取数路径）。
- `surface=share` 同样裁：`monitoring.escalate.threshold` 与 `acceptance[].target` 可公开，但 `monitoring.notify`（内部通道）与 llm-judged 类断言的 rubric 不下发——沿用 console 既有的服务端裁剪纪律。
- 未声明这两项的队（实测 89/100 台）整区不出现，不渲染空壳。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `pack-console` — 控制台 view model 新增 `contract` 字段（声明契约，与 blocks 的读数并列而非混入）；新增一条「契约区」呈现要求与 share 面裁剪规则。

## Impact

- **服务端**：`server/console-blocks/index.js`（组装 view model 时挂 `contract`）、`server/routes/fleets.js::serveConsole`（把 installed manifest 的 acceptance/monitoring 传进去，已有取数路径）。
- **前端**：`web/src/components/console/ConsoleBody.tsx` + `console-types.ts`（新区域，复用详情页已有的 `AcceptanceSection` / `MonitoringSection` 呈现逻辑——两处必须同形，否则同一份声明在两个页面两种读法）。
- **测试**：`scripts/test-console-contract-surface.mjs`（新增）、`e2e/facet-shell.spec.js` 或 `e2e/fleets*.spec.js`（该区在无声明时不出现）。
- **不改**：console 块闭集、六个 builder、`pack-console` 既有的块级契约。
