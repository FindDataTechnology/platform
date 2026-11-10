# Tasks — verify-zhiyu-live-eyes

> 三项都"有代码、缺条件"。每项写明触发条件与一条可直接跑的命令；条件未到就保持 `- [ ]`。

## 1. live 浏览器眼（访客链路端到端）

- [ ] 1.1 换有效口令（`.env` 的 `PAAS_TEST_PASSWORD`，在环境里改，**不要**进出口对话），然后跑：
      `cd paas && PW_LIVE=1 LIVE_SERVICE_URL=https://platform.finddatatech.cloud npx playwright test e2e/live-zhiyu-embed.spec.js --project=live`
      判据：绿，且断言里两条新行为成立——首屏请求 `/widget/<token>/messages?tail=200`、实时流请求 `/events?after=<cursor>`；
      该 spec 自带清理（结束房 + 吊销两条令牌）。注意 `live-helpers.js` 默认的 `LIVE_SERVICE_URL`（23.144.68.246:30950）已不可达，必须显式覆盖。
- [ ] 1.2 跑通后把 `polish-zhiyu-reception-welcome-line` 与 `fix-zhiyu-room-lifecycle-and-bridge-watermark` 的 4.3 证据补进各自的归档件（只补证据，不重开）。

## 2. 健康抖动合并的生产样本

- [ ] 2.1 造/等一个可观察对象：一间 **active** 房订阅一支会抖的队（或把现有 ended 订阅房重开），观察 ≥30 分钟；
      判据：抖动窗口内 `zy_room_messages` 里 `provenance='fleet-room-bridge' AND json_extract(meta,'$.at')` 无新增行，
      而稳定满 `ZHIYU_HEALTH_SETTLE_MS`(默认 10 分钟) 后恰落一行且尾注「其间抖动 k 次已合并」；
      同时 `zy_fleet_subs.watermark` 里 `healthPending` 在观察期非空、结算后归 null。
- [ ] 2.2 若长期无自然抖动样本：在测试房手工构造（改 `abnormalCount` 对应的 counts 字段来回翻），一次即可结案。

## 3. 收口

- [ ] 3.1 三项都结案后归档本单，并把结论回写进 `polish-zhiyu-reception-welcome-line` / `debounce-zhiyu-fleet-health-events` 的归档件（一行 evidence 即可）。
