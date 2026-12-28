# Tasks: wanxing-metering-console-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 落地 `us-wx-metering-console` 的 story-evidence 载体（真跑探针 + 判据 + 双侧登记）：
  - [x] 1.1.1 新增 `scripts/wanxing-metering-console-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的真实实现（真实 Express 应用 + 真实 SQLite 账本 + 真实回环 HTTP 上游，不触网、不读本机凭据），真跑两条场景：
    - [x] `acc-wx-3`：启动真实 facade 控制台（`console.js` + `selfservice.js` + 真实 SQLite store）并接入真实 observer——未登录/无效凭据访问 8 个控制台读面全部 401；提供者 A 登录只见自己部署的调用记录（2 回合 / 3 分钟）与结算汇总（`fleet/summary` `usd30d=1.5`、`resource-bill` 待结算 `$1.5` 且费率可见、`my/earnings` totals `0.75/0.25/2`），读他人部署 403；提供者 B 只见自己（1 回合 / 4 分钟 / `usd30d=1`）；平台运营（ops 凭据）见全量（3 回合 / 7 分钟 / 待结算 `$2.5`、两部署）但 `my/earnings` 403（角色范围不同）；提供者经控制台 board 见 workload 用量 `calls_total=1` / 计量单价 `unit_price_usd=0.0025` / 成本 `cost.usd=0.0025`，控制台生成结算 `created_by=提供者` 且 `reconciliation.matches_amount=true`
    - [x] `acc-wx-4`：声明并上架驻留服务（`unit_price_usd=0.0025`）；调用前后各浏览一次目录（列表 + 详情）均不新增计量行（`invocations.summary.total` 恒 0→1，`usage.calls_total` / `cost.usd` 不变）；经稳定入口持 workload-key 真实调用一次后计量行含 `started_at`（时间）、`caller=metering-caller`（`caller_kind=workload-key` / `key_id`）、`cost.unit_price_usd=0.0025`（单价）、`cost.usd=0.0025`，并与 workload 的 `usage.calls_total=1`、`cost.usd=0.0025` 对齐
  - [x] 1.1.2 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-metering-console.acc-wx-3` / `acc-wx-4` 判据，定位兄弟仓 `fd-wanxing` 可运行检出（支持 `FD_WANXING_ROOT` 覆盖并扫描 `git worktree list`，要求实现文件与已安装依赖齐全；都没有时在临时目录克隆主仓并检出钉住提交 `d88d9f9` 复用其 `node_modules`，跑完清理），找不到实现/依赖或断言失败时具名报红（不 skip）
  - [x] 1.1.3 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明：`us-wx-metering-console.acc-wx-3` / `.acc-wx-4` → `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-metering-console --scenario <id>`，expect=pass）与 `specs/wanxing-metering-console-evidence/spec.md` 规格增量（4 条 Requirement + 4 条 Scenario，带实质 `## Purpose`）
  - [x] 1.1.4 在 `product-blueprints/wanxing.yaml` 的 `us-wx-metering-console` 登记 `links.changes: [wanxing-metering-console-evidence]` 并追加蓝图 history v33（version 32 → 33，updated 2026-12-29）；故事正文、两条 acceptance 与 `status: ready` 保持不变（不标 verified）
  - [x] 1.1.5 新增 `proposal.md` / `tasks.yaml` / `.openspec.yaml`（story-evidence 载体 change）；`node scripts/check-story-acceptance-decl.mjs wanxing-metering-console-evidence` 输出 `2 scenario declaration(s) valid`
  - [x] 1.1.6 收尾归档（sprint-20261229-061321 pkt-035）：补全可核对的 `tasks.md` 勾选清单；`openspec archive wanxing-metering-console-evidence --yes` 将活跃 change 整体移入 `openspec/changes/archive/2026-12-29-wanxing-metering-console-evidence/`，并把 delta spec 合并进 `openspec/specs/wanxing-metering-console-evidence/spec.md`

## 2. 验证

- [x] 2.1 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-metering-console --scenario acc-wx-3` → `pass us-wx-metering-console.acc-wx-3`，exit 0（未登录/无效凭据 8 个控制台读面 401；提供者 A 见自己部署调用记录 2 回合/3 分钟与结算汇总 `usd30d=1.5`/待结算 `$1.5`/earnings `0.75/0.25`、读他人 403；提供者 B 只见自己 1 回合/4 分钟/`usd30d=1`；ops 见全量 3 回合/7 分钟/待结算 `$2.5` 但 `my/earnings` 403；控制台 board 见 `calls_total=1`/`unit_price_usd=0.0025`/`cost.usd=0.0025`，控制台生成结算 `created_by=提供者` 且 `reconciliation.matches_amount=true`）
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-metering-console --scenario acc-wx-4` → `pass us-wx-metering-console.acc-wx-4`，exit 0（驻留服务入口调用后计量行含 `started_at`/`caller=metering-caller`(`caller_kind=workload-key`,`key_id`)/`cost.unit_price_usd=0.0025`/`cost.usd=0.0025`，与 `usage.calls_total=1`/`cost.usd=0.0025` 对齐；调用前后各浏览一次目录（列表+详情）均未新增计量行，`total` 恒为 0→1，`usage` 不变）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs wanxing-metering-console-evidence` → 归档前 `2 scenario declaration(s) valid`（exit 0）；归档后活跃区无该 change，脚本输出 `no acceptance.yaml scenarios (ok)`（exit 0，归档 `acceptance.yaml` 随目录保留）
- [x] 2.4 `openspec validate wanxing-metering-console-evidence --strict` → 归档前 `Change 'wanxing-metering-console-evidence' is valid`（exit 0）；归档后主规格 `openspec validate wanxing-metering-console-evidence --type spec --strict` valid；`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml` → `OK — 62 story(ies), version 33` + `✔ strict 通过`
- [x] 2.5 `git diff --check` → exit 0

## Workflow follow-up

- 已用 `openspec archive wanxing-metering-console-evidence --yes` 归档到 `openspec/changes/archive/2026-12-29-wanxing-metering-console-evidence/`，并把 `specs/wanxing-metering-console-evidence/spec.md` 合并进 `openspec/specs/wanxing-metering-console-evidence/spec.md`；`acceptance.yaml` 随归档目录保留供 tide-blueprint 继续统计 scenarioCoverage。
- 故事 `us-wx-metering-console` 的 `status` 保持 ready，由 Tide gate/verdict 按 acceptance.yaml 与场景证据判定是否 verified，不手改蓝图 status。