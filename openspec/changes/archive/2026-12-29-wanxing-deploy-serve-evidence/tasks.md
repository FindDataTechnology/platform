# Tasks: wanxing-deploy-serve-evidence

## 1. 故事证据载体

- [x] 1.1 落地 `us-wx-deploy-serve` 的 story-evidence 载体（真跑探针 + 带日期回执 + 判据 + 双侧登记）：
  - [x] 1.1.1 新增 `scripts/wanxing-deploy-serve-probe.mjs`：直接加载兄弟仓 `fd-wanxing` 的 fleet-observer（真实 Express 应用 + 真实 SQLite 账本 + 回环 HTTP 上游，不触网、不读本机凭据），真跑「声明 `wx-deploy-serve`（`kind=agent-service`，`requirements.health_url=/health`）即 201 `status=online` 且 `listing=unlisted` → 等待周期健康探针自动 `healthy`、`reason=null` 并带真实 `probed_at` → 上架提交（`pending`，目录仍不可见）+ 审核通过（`approved`）后公开目录可见且声明 `entry.stable_path` / `entry.auth={required:true, scheme:"Bearer", credential:"workload-key"}` → 经统一稳定入口 `/api/fleet/v1/workloads/:id/entry/*` 调用：workload-key 200 且上游真实回显、平台 token 200，无凭据 401 `AUTH_REQUIRED`、跨 workload 凭据 401 `INVALID_CALLER_KEY` → 同数据根关闭并重开 observer 后仍 `online`、目录可见、健康恢复 `healthy`、同一凭据仍 200、`usage.calls_total` 连续保留（`calls_total=3` / `calls_rejected=2`）」；`--capture-receipt <path>` 可复现写回带日期部署-驻留回执
  - [x] 1.1.2 新增 `receipts/deploy-serve-2026-12-29.json`：2026-12-29 真跑采集的部署-驻留回执（`date`/`captured_at`、`subject.repo=fd-wanxing`、`fd-wanxing@d88d9f9eb50a9a41f43c09934351cc67e9dea815`、`observer.js` / `workload-plane.js` / `store.js` 文件 sha256 与上述全部判据读数）
  - [x] 1.1.3 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wx-deploy-serve.acc-wx-5` 判据，先真跑探针（找不到 `fd-wanxing` 实现/依赖或断言失败时具名报红，不 skip），再核对带日期回执的 schema/story/scenario/date/提交号/文件指纹/判据口径，并比对回执文件指纹与本次真跑检出；回执路径兼容归档前后（活跃 change 目录或 `openspec/changes/archive/*-wanxing-deploy-serve-evidence/`）
  - [x] 1.1.4 新增 change 级 `acceptance.yaml`（`us-wx-deploy-serve.acc-wx-5` 1 条 `command-succeeds` 场景声明）与 `specs/wanxing-deploy-serve-evidence/spec.md` 规格增量
  - [x] 1.1.5 在 `product-blueprints/wanxing.yaml` 的 `us-wx-deploy-serve` 登记 `links.changes: [wanxing-deploy-serve-evidence]` 并追加蓝图 history v29（version 28 → 29，updated 2026-12-29）；故事正文、`status: ready` 与验收场景不变（不标 verified）
  - [x] 1.1.6 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）；`node scripts/check-story-acceptance-decl.mjs wanxing-deploy-serve-evidence` 输出 `wanxing-deploy-serve-evidence: 1 scenario declaration(s) valid`

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-deploy-serve --scenario acc-wx-5` → `pass us-wx-deploy-serve.acc-wx-5: …`（真跑 fd-wanxing Runtime Plane：声明即 online → 等待探针 healthy → 审核后目录可见 → 统一门面 workload-key/平台 token 200、无凭据 401 `AUTH_REQUIRED`、跨 workload 401 `INVALID_CALLER_KEY` → 重启后仍 online/healthy/目录可见、同一凭据仍 200、`calls_total=3`；并核对回执 `2026-12-29` / `fd-wanxing@d88d9f9`）
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs wanxing-deploy-serve-evidence`（1 条场景声明 valid；归档后对该脚本输出 `no acceptance.yaml scenarios (ok)`）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml`（OK — 62 story(ies), version 32）与 `openspec validate wanxing-deploy-serve-evidence --strict`（Change 'wanxing-deploy-serve-evidence' is valid；归档后 `--type spec --strict` 输出 Specification 'wanxing-deploy-serve-evidence' is valid）

## Workflow follow-up

- 收尾归档：`openspec archive wanxing-deploy-serve-evidence --yes` 把活跃 change 整体移入
  `openspec/changes/archive/2026-12-29-wanxing-deploy-serve-evidence/`，并把
  `specs/wanxing-deploy-serve-evidence/spec.md` 合并进
  `openspec/specs/wanxing-deploy-serve-evidence/spec.md`；故事保持 ready，由 Tide gate/verdict 按场景证据判定是否 verified。
