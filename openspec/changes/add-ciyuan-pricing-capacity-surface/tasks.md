# Tasks: add-ciyuan-pricing-capacity-surface

> 链路：生产者（已出片，进镜像 grep 实证）→ `fetchCapabilities` 归一化 → `readEntitlement` → 设置页卡片。
> 本单只补后三跳，不动生产者、不动契约、不动计费与调度。

## 1. 提案

- [ ] 1.1 `proposal.md`：Why 带三处实证（进镜像 grep / 真机 JSON / 消费侧丢弃点）、What Changes、Capabilities、Impact——验证：四节齐备
- [ ] 1.2 `specs/ciyuan-pricing-capacity-surface/spec.md`：三条 Requirement（区分峰谷叙述 / null 不折 0 / 不作闸门），每条 2 个 Scenario——验证：`openspec validate add-ciyuan-pricing-capacity-surface --strict` exit=0

## 2. 消费端归一化

- [ ] 2.1 `lib/ciyuan-capabilities.js`：`normalizePricing` —— `peak`/`multiplier`/`peak_ends_at`/`next_offpeak_start`/`next_offpeak_end`/`timezone`/`source`/`advisory`；`multiplier` 非有限数或 `peak` 非布尔 ⇒ 整块 `null`。验证：单测喂坏形状得 `null`
- [ ] 2.2 同文件：`normalizeCapacity` —— `model`/`sustainable_rps`/`error_ratio`/`sample_active_minutes`/`confidence`/`source`/`advisory`；`model` 空串 ⇒ `null`；三个数值任一存在但非有限数 ⇒ 整块 `null`（半可信对象会诱人把「读不到」读成 0）。验证：单测三条
- [ ] 2.3 同文件：`offpeakAdvisory(pricing, now?)` 纯函数，返回 `{state: "offpeak"|"peak"|"unknown", until, multiplier}`——**已在低谷时 `until` 取 `next_offpeak_end`**，不得把起点说成「下次」。验证：两个方向的单测
- [ ] 2.4 `fetchCapabilities` 返回值新增 `pricing` / `capacity`（缺省皆 `null`）——验证：既有 9 条用例仍绿（不得回归）

## 3. 服务端与前端

- [ ] 3.1 `server/routes/ciyuan-account.js:readEntitlement` 透出 `pricing`/`capacity`；`unavailableReason` 判据补上两者（有任一项数据即不算 `no_data`），三分类不变——验证：`scripts/test-ciyuan-account.mjs` 增用例
- [ ] 3.2 `web/src/components/extensions/CiyuanAccountConnectPanel.tsx`：加两行（峰谷 / 吞吐），`null` 走既有 `noData` 文案——验证：`data-testid="ciyuan-account-pricing"`、`"ciyuan-account-capacity"` 可断言
- [ ] 3.3 5 个语种包补键（en/es/fr/ja/zh 按 `web/src/locales/` 实际目录）——验证：脚本比对各语言键集合一致，无缺键

## 4. 终验

- [ ] 4.1 `node --test scripts/test-ciyuan-capabilities.mjs scripts/test-ciyuan-account.mjs` 全绿
- [ ] 4.2 `npx biome check` 对改动文件干净；`npm run typecheck` exit=0（web + packages）
- [ ] 4.3 `openspec validate add-ciyuan-pricing-capacity-surface --strict` exit=0
- [ ] 4.4 真机对照：用生产 `LLM_API_KEY` 调 `GET /v1/ciyuan/capabilities`，把返回的 `pricing`/`capacity` 喂给 `offpeakAdvisory`，断言叙述与线上 `peak:false` 一致（「当前处于低谷，直到 2026-11-16T01:00Z」）——验证：脚本输出该句
