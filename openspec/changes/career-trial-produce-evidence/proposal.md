---
stories:
  - us-a-trial-produce
---

# career 故事证据：agent 代候选方完成试作交付并留证

## Stories

- us-a-trial-produce

## Why

career 蓝图里 `us-a-trial-produce` 已是 ready，但它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

本仓此前只有 `us-h-seeker-approve-trial`（求职者拍板试作三件套边界）的蓝图文案，没有可执行的试作交付能力。本 change 把「副驾执行代候选方在确认过的三件套边界内完成试作并留证」落成可跑的内核 + CLI + 场景探针：

- `lib/trial-produce.js`（纯函数，零 IO）：三件套边界确认 `confirmTrialBoundary`（交付物+停止点 / 付费与否显式 / 知情同意双方确认，缺任一 `missing` 点名缺项、不开工）、越界检查 `checkTrialRequest`（未知交付物 / 追加范围 / 越过或改动停止点逐项给原因）、边界内执行 `executeTrial`（交付物与停止点严格按确认边界；可取可复跑证据命令/路径；越界请求拒绝并回报，执行 0 项）、本地履约记录 `recordTrialSubmission`（承诺 id+判据版本+证据+日期，内容寻址幂等）与陈旧扫描 `scanStaleFulfillments` / 读面 `readFulfillmentView`（判据升版或到期 → stale + staleReasons，读面区分 standing，重复扫描幂等）。
- `scripts/trial-produce.mjs`（CLI）：`confirm` / `produce`（把交付物落盘到 `--out-dir`、算 sha256、按需实跑证据命令记 exitCode；越界或三件套不齐时不落盘不执行，按 refused/rejected 回报）/ `submit` / `stale-scan` / `read`；默认账本 `~/.career/trial-fulfillment.json`（`--store` 或 `TRIAL_FULFILLMENT_FILE` 可覆写，原子写）。
- `lib/trial-produce.test.mjs`：11 条单测（含 CLI 端到端）。
- `scripts/test-career-stories.mjs`：新增 `us-a-trial-produce.acc-a-trial-1` / `acc-a-trial-2` 两条真跑 CLI 的场景判据。

缺的是 change 侧的场景声明与蓝图侧 `links.changes` 双侧登记。本包基于当前基线重新落盘，不依赖上一次未落地 main 的集成产物，也不改动 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 等易冲突的宿主路由文件。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-a-trial-produce.acc-a-trial-1` / `acc-a-trial-2`），target 指向 `node scripts/test-career-stories.mjs --story us-a-trial-produce --scenario <id>`。
2. `specs/career-trial-produce-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
3. `lib/trial-produce.js`、`scripts/trial-produce.mjs`、`lib/trial-produce.test.mjs`：试作交付内核、CLI 与单测。
4. `scripts/test-career-stories.mjs`：两条场景判据（真跑 CLI，临时目录、不联网、不写用户账本）。
5. 蓝图 `product-blueprints/career.yaml` 的 ready 故事 `us-a-trial-produce` 双侧登记（`links.changes` 挂本 change，版本 13→14；status 保持 ready，不手改 verified）。

## 判据口径

- `acc-a-trial-1`：三件套齐备（交付物清单 + 停止点 + `paid:{paid:false}` 显式 + 知情同意双方确认/时间）→ `confirm` 返回 confirmed 且边界带内容寻址 id；`produce` 在边界内交付 2 件，交付物集合/顺序与确认边界一致、`stopPoint`/`stoppedAt` 等于确认边界，每件交付物落盘文件存在且 sha256 与证据一致、证据命令真跑 exitCode=0；越界请求（未知交付物 `d9`、追加「加做生产部署并上线」、越过停止点）→ `status=rejected` / `code=OUT_OF_BOUNDARY` 回报三类原因、执行 0 项、不落盘任何文件；三件套缺 `paid` → `status=refused` / `code=BOUNDARY_INCOMPLETE`、`missing` 点名 `paid`、不开工落盘。
- `acc-a-trial-2`：交付结果 `submit --to 招聘方·试作评审 --date 2026-12-28` → 本地履约记录一条：`id=fr-*`、`commitmentId=cm-trial-20261228`、`criteriaVersion=v1`、`date=2026-12-28`、`submittedTo`、`evidence`（每条带 deliverable + command/path）；`read` 新记录 `standing=current`；`stale-scan --criteria cm-trial-20261228=v2` 判据升版 → `changed=1` 且 `staleReasons` 含 `criterion_bumped(v1->v2)`、读面 `standing=stale`/`counts.stale=1`；同样扫描重复一次 `changed=0`（幂等）。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图故事 Given 写「三件套已确认」：本实现把确认落成边界记录里的三件套字段 + `consent.confirmedBy`（双方至少两方）+ `consent.confirmedAt`；人侧拍板流程（`us-h-seeker-approve-trial`）尚未实现，本 change 只消费「已确认」的边界记录，不伪造人侧签字。
- 蓝图故事写「提交对方」：本实现把提交记为本地履约记录里的 `submittedTo` + `submittedAt`，不接远端承诺登记账服务（`fd-commitment-registry`）也不发外网。
- 蓝图文案写「陈旧可追溯」：本实现以判据版本变化（`criterion_bumped`）与记录到期（`expired`）两种触发标 `stale` 并追加 `staleReasons`，与 `commitment-ledger` 同口径；到期需调用方在提交时给出 `expiresAt`。
- 试作执行是本地交付物落盘 + 证据命令实跑（exitCode 实测）；不代连真实招聘平台/账号，不做外部发布。

## Non-goals

- 不改 `product-blueprints/career.yaml` 的故事正文与 `status: ready`（不手改 verified，由 Tide gate / story verdict 按证据判定）。
- 不实现 `us-h-seeker-approve-trial` 的人侧三件套确认交互（另一条 ready 故事）。
- 不修改 `lib/commitment-ledger.js` 的登记账格式；本地履约记录是独立账本文件（schema `trial-produce/v1`）。
- 不修改 `server.js`、`lib/rbac-host-routes.js`、`rbac/services/facet-host.json` 等宿主路由文件（避免与最新 main 集成冲突）。