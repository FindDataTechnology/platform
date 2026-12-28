# Tasks: wanxing-playground-before-buy-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 新增 `scripts/wanxing-playground-before-buy-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer 与 wanxing-facade 公开目录路由（真实 Express 应用 + 真实 SQLite 账本 + 回环 HTTP 上游，不触网、不读本机凭据），真跑两条场景——`acc-wx-play-1`：声明并审核上架带定价（`unit_price_usd=0.003`）且开启试调（`POST /echo`）的在架服务 `wx-play-trial` → 匿名公开目录列表/详情可见 → 匿名试调 200 且返回上游真实响应体（回显 payload、`x-wanxing-playground=1`），`billing` 明示 `charged=false`/`amount_usd=0`/`quota_deducted=false`/`unit_price_usd=0.003` 与「试调不扣额度」，试调后 `calls_total=0`/`active_leases=0`/结算 `NO_BILLABLE_CALLS`、事件 `playground_called`（actor=`public-playground`），GET `/health` 覆盖路径同样返回真实响应；`acc-wx-play-2`：未过审 → `409 PLAYGROUND_NOT_OPEN` `missing=["listing"]`、提供方关闭试调 → `409 PLAYGROUND_NOT_OPEN` `missing=["playground"]`、运行时凭据缺失 → `409 PLAYGROUND_CREDENTIAL_MISSING` `missing=["credentials:<NAME>"]`/`credential_names=["<NAME>"]`，三例上游命中恒为 0 且响应无伪造成功体、拒绝记入 `playground_refused` 事件；扩展 `scripts/test-wanxing-runtime-stories.mjs` 增加 `us-wx-playground-before-buy.acc-wx-play-1` / `.acc-wx-play-2` 判据（复用 `resolveFdWanxingRoot`，支持 `FD_WANXING_ROOT` 覆盖并扫描 `git worktree list` 检出，缺实现/依赖或断言失败具名报红不 skip）
- [x] 1.2 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`specs/wanxing-playground-before-buy-evidence/spec.md` 规格增量，以及 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.3 在 `product-blueprints/wanxing.yaml` 为 `us-wx-playground-before-buy` 登记 `links.changes: [wanxing-playground-before-buy-evidence]` 并追加 history v30（version 29 → 30，updated 2026-12-29；故事正文、acceptance 与 status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node scripts/check-story-acceptance-decl.mjs wanxing-playground-before-buy-evidence` → `wanxing-playground-before-buy-evidence: 2 scenario declaration(s) valid`
- [x] 2.2 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-playground-before-buy --scenario acc-wx-play-1` 与 `--scenario acc-wx-play-2`，两条均 `pass`（真跑 fd-wanxing Runtime Plane + 公开目录面：试调 200 返回上游真实响应体且零扣费；三种拒绝路径 409 明确报缺且上游 0 命中）
- [x] 2.3 通过 `node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml`、`openspec validate wanxing-playground-before-buy-evidence --strict` 与 `git diff --check`

## Workflow follow-up

- 归档时用 `openspec archive wanxing-playground-before-buy-evidence --yes` 把 change 移入
  `openspec/changes/archive/2026-12-29-wanxing-playground-before-buy-evidence/`，并将
  `specs/wanxing-playground-before-buy-evidence/spec.md` 合并进
  `openspec/specs/wanxing-playground-before-buy-evidence/spec.md`；故事 status 保持 ready，
  由 Tide gate/证据链判定 verified。