# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/trial-produce.js`（纯函数内核：三件套确认 `confirmTrialBoundary` / 越界检查 `checkTrialRequest` / 边界内执行 `executeTrial` / 本地履约记录 `recordTrialSubmission` / 陈旧扫描 `scanStaleFulfillments` / 读面 `readFulfillmentView`）
- [x] 1.2 新增 `scripts/trial-produce.mjs`（CLI：`confirm` / `produce` 落盘+实跑证据命令记 exitCode / `submit` / `stale-scan` / `read`，原子写默认账本 `~/.career/trial-fulfillment.json`）
- [x] 1.3 新增 `lib/trial-produce.test.mjs`（11 条单测 + CLI 端到端）
- [x] 1.4 在 `scripts/test-career-stories.mjs` 新增 `us-a-trial-produce.acc-a-trial-1` / `acc-a-trial-2` 两条真跑 CLI 场景判据（临时目录、不联网、不写用户账本）
- [x] 1.5 新增 `openspec/changes/career-trial-produce-evidence/acceptance.yaml` 与 `specs/career-trial-produce-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `acc-a-trial-1` / `acc-a-trial-2`
- [x] 1.6 在 `product-blueprints/career.yaml` 为 `us-a-trial-produce` 登记 `links.changes: [career-trial-produce-evidence]`，蓝图 version 13→14、updated 2026-12-29 并追加 history v14（故事正文、两条验收场景与 `status: ready` 不变）

## 2. 验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-a-trial-produce --scenario acc-a-trial-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-a-trial-produce --scenario acc-a-trial-2` → pass（exit 0）
- [x] 2.3 `node --test lib/trial-produce.test.mjs` → 全绿
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs career-trial-produce-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` → OK — 23 story(ies), version 14
- [x] 2.6 `/opt/homebrew/bin/openspec validate career-trial-produce-evidence --strict` → valid
- [x] 2.7 `biome check`、`node --check`、`git diff --check` 通过

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 蓝图故事 Given 写「三件套已确认」：本实现只消费已确认的三件套边界记录（三件套字段 + `consent.confirmedBy` 双方 + `consent.confirmedAt`），不实现人侧拍板流程（`us-h-seeker-approve-trial`），不伪造人侧签字（边界登记已核对：`confirmTrialBoundary` 要求 `consent.confirmedBy` 去重后 ≥2 方且 `consent.confirmedAt` 合法，缺项回 `missing` 不开工；单测「三件套齐备 / 缺任一」覆盖）
- [x] 3.2 蓝图故事写「提交对方」：本实现记为本地履约记录 `submittedTo` + `submittedAt`，不接远端承诺登记账服务、不发外网（边界登记已核对：`recordTrialSubmission` 写 `submittedTo` / `submittedAt`，CLI `submit` 只读写本地 `--store` 账本文件、无网络调用；单测与 acc-a-trial-2 覆盖）
- [x] 3.3 蓝图故事写「陈旧可追溯」：以判据版本变化 `criterion_bumped` 或记录到期 `expired` 标 `stale` 并追加 `staleReasons`，到期需提交方显式给 `expiresAt`（边界登记已核对：`scanStaleFulfillments` 两类原因均覆盖；`lib/trial-produce.test.mjs` 新增 CLI 端到端用例覆盖 `submit --expires-at` → 到期 `stale-scan` 追加 `expired(2027-01-10T00:00:00.000Z)` → 读面 `standing=stale` → 重复扫描幂等）
- [x] 3.4 故事 `status` 保持 `ready`，不手改为 verified；是否升 verified / 归档留给 Tide gate/verdict 与流程门（已核对 `product-blueprints/career.yaml` 的 `us-a-trial-produce.status: ready`，本包未改蓝图）

## Workflow follow-up

- 归档 `career-trial-produce-evidence` 时按流程把 `specs/career-trial-produce-evidence/spec.md` 合并进 `openspec/specs/`。
- `product-blueprints/career.yaml` 的 `us-a-trial-produce` `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算。