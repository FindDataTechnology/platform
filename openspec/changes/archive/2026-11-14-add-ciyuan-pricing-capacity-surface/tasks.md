# Tasks: add-ciyuan-pricing-capacity-surface

> 链路：生产者（已出片，进镜像 grep 实证）→ `fetchCapabilities` 归一化 → `readEntitlement` → 设置页卡片。
> 本单只补后三跳，不动生产者、不动契约、不动计费与调度。

## 0. 先决条件（执行中发现，必须先落）

- [x] 0.1 **实测主线缺整条消费面**：`gitee/main` 上 `server/routes/ciyuan-account.js` 无
  `readEntitlement`（0 次）、面板无 `entitlement`（0 次）、类型无 `CiyuanAccountEntitlement`（0 次）
  ⇒ 归档 change `ciyuan-consumer-surface` 的 2.1/2.2 是「落地但从未合入主线」，生产上也没有过。
  本次以 `git cherry-pick` 回放 `455f8a40c` 落回主线（唯一冲突在 `lib/ciyuan-capabilities.js`，
  两侧均为整块新增，保留双方）——验证：`git log gitee/main..HEAD` 含该回放，冲突解决后模块可 import
- [x] 0.2 生产者出片实证（不认 git，认镜像）：生产 `sub2api:sha-82a93f9`，pod 内
  `grep -ac next_offpeak_start /app/sub2api` = 1、`sustainable_rps` = 1——验证：两次 grep 各命中 1

## 1. 提案

- [x] 1.1 `proposal.md`：Why 带三处实证（进镜像 grep / 真机 JSON / 消费侧丢弃点）、What Changes、Capabilities、Impact——验证：四节齐备
- [x] 1.2 `specs/ciyuan-pricing-capacity-surface/spec.md`：三条 Requirement（区分峰谷叙述 / null 不折 0 / 不作闸门），每条 2 个 Scenario——验证：`openspec validate add-ciyuan-pricing-capacity-surface --strict` exit=0（2026-11-14 实跑 `is valid`）

## 2. 消费端归一化

- [x] 2.1 `lib/ciyuan-capabilities.js`：`normalizePricing` —— 8 个字段；`peak` 非布尔或 `multiplier` 非有限数/
  `< 1` ⇒ 整块 `null`（生产者语义 1.0 = 低谷）。验证：5 类坏形状单测各证一次
- [x] 2.2 同文件：`normalizeCapacity` —— `model` 空 ⇒ `null`；三个数值各自允许 `null`（样本不足），
  但给了值却非有限非负 ⇒ 整块 `null`；`confidence` 不认识 ⇒ `null`（不伪造 `low`）。
  验证：三条单测（负 rps / 空 model / 未知 confidence）
- [x] 2.3 同文件：`offpeakAdvisory(pricing, now?)` —— 低谷态 `until` 取 `next_offpeak_end`；
  窗口已过 ⇒ `unknown`。验证：三向单测（低谷用结束 / 高峰用 peak_ends_at / 过期转 unknown）
- [x] 2.4 `fetchCapabilities` 返回值新增 `pricing` / `capacity` + JSDoc——验证：既有 19 条用例零回归

## 3. 服务端与前端

- [x] 3.1 `server/routes/ciyuan-account.js:readEntitlement` 透出 `pricing`/`capacity`/`offpeak`；
  `unavailableReason` 改为「四项事实任一在场即非 no_data」。验证：三条 account 单测
  （两段到面板 / 只有峰谷也不算无数据 / 旧版词元缺字段仍可用）
- [x] 3.2 `web/src/components/extensions/CiyuanAccountConnectPanel.tsx`：两行
  （`ciyuan-account-pricing` / `ciyuan-account-capacity`），`null` 走既有 `noData` 文案
- [x] 3.3 `packages/core/src/api/extensions-api.ts` 补两段类型 + `offpeak`；
  5 个语种各 5 个键（`pricing`/`pricingOffpeak`/`pricingPeak`/`until`/`capacity`）——验证：`check:locales` EXIT=0

## 4. 终验

- [x] 4.1 `node --test scripts/test-ciyuan-capabilities.mjs` 26/26 pass；`scripts/test-ciyuan-account.mjs` 19/19 pass
- [x] 4.2 `npx biome check` 六个改动文件：`Checked 6 files … No fixes applied`；`npm run typecheck` EXIT=0
      （注：worktree 首次跑红在环境——链接来的 `node_modules` 里 TypeScript 比 tsconfig 新、缺 `vite/client`；
      `npm --prefix web ci` 后转绿，与本次改动无关）
- [x] 4.3 `openspec validate add-ciyuan-pricing-capacity-surface --strict` exit=0
- [x] 4.4 真机对照（生产 `LLM_API_KEY`，HTTP 200，`serving=85`）：
      `pricing={peak:false,multiplier:1,nextOffpeakStart:"2026-11-14T12:31Z",nextOffpeakEnd:"2026-11-16T01:00Z"}`、
      `capacity={model:"deepseek-v4.1-flash",sustainableRps:0.3333,errorRatio:4.17%,sampleActiveMinutes:3969,confidence:"high"}`
      ⇒ `offpeakAdvisory` 返回 `{state:"offpeak",until:"2026-11-16T01:00:00Z"}`，文案
      「当前处于低谷 ×1.00，直到 2026-11-16T01:00:00Z」——**用的是结束时刻，起点没被当成「下次」**

## 5. 未做（有意）

- [x] 5.1 **裁决：不做**。用 `capacity.sustainableRps` 去压 sync 的探针并发：85 个模型 / 0.33 rps ≈ 4 分钟，
      会显著拖慢一次 sync。契约与 design D3 都要求这两段只做建议，故本单不接这条线；
      真要做需先量「探针被 429 打回」的发生率
- [x] 5.2 **裁决：不做（本单范围外）**。用 `pricing` 让非紧急批处理等到低谷再发：需要先定「哪些作业可推迟」，属于调度策略，另立单

## 6. e2e 抓出的两处缺陷（本单内修）

- [x] 6.1 **auth-off 部署里额度可能整块为空**：`entitlementFor` 原来在 `email` 为空时直接
  返回 `null`，而 `status()`/`liveToken()` 都把空身份归一到 `MACHINE_OWNER_KEY`。
  后果是 hermetic 运行与无 SSO 的单租户部署里，卡片显示「已连接」却永远没有额度段。
  改为按同一个归一身份读取（缓存键用 `__machine__`）——验证：e2e 里 `PAYLOAD` 出现完整三段
- [x] 6.2 **刚绑完不显示额度**：`POST /connect` 的响应不带 `entitlement`（设计如此：写路径不去打上游），
  而面板绑定后直接用该响应当 `conn`、不重读 ⇒ 绑完这一刻额度/峰谷/吞吐三行都不出现，
  要等下次进页面。改为写路径成功后补一次 `refresh()`——验证：`e2e/ciyuan-account.spec.js` 6/6 通过
