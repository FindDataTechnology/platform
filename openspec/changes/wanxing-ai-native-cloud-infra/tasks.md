# 任务：wanxing-ai-native-cloud-infra

- [x] 1.1 `product-blueprints/wanxing.yaml` v3 → v4：vision/problem/outcomes/roles/out_of_scope 重写为「AI 原生云端基础设施」；新增 5 条 draft 故事（挂本 change）；旧 10 条故事保留 active
  - 验证：`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml` → `OK — 15 story(ies), version 4`
- [x] 1.2 `product-blueprints/wanxing-runtime.yaml` v2 → v3：运行面口径对齐（vision/problem 措辞 + O5 多负载共用运行面契约）；3 条故事不改
  - 验证：`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing-runtime.yaml` → `OK — 3 story(ies), version 3`
- [x] 2.1 `CONTEXT.md` 萬星词条 + `web/public/domains.json` / `facet/web/public/domains.json` 的 wanxing 定位字段同步
  - 验证：`node scripts/check-domain-access.mjs`（`domain access vocabulary OK (2 files)`）、`node scripts/check-domains-no-private-paths.mjs`（`✓ domains.json 无私有仓路径（扫描 2 个文件）`）、`test-wanxing-runtime-stories.mjs` 4 场景全 pass
- [x] 2.2 跨仓 `fd-wanxing`：`PRODUCT.md` 的 Product Purpose / Positioning 同步（隔离 worktree `fd-wanxing-wanxing-cloud-infra-wt`，分支 `blueprint/wanxing-ai-native-cloud-infra-20261225`，commit `98ee8c2`；同提交同步 CONTEXT.md / README.md / README.zh-CN.md 首段口径）。2026-12-26 续：commit `5a7bb86` 同步站点前台文案（IntroView h1/副标题、页脚定位行、页头副标题）、`views.test.jsx` 断言、`openspec/specs/wanxing-web/spec.md` 页脚定位行、`openspec/config.yaml` context、`package.json` description；`npm --prefix wanxing-web test` 171/171 pass，`npm test`（根）564 pass / 0 fail / 3 skipped
- [x] 3.1 影响报告落 `notes/blueprint-impact.md`（`node scripts/tide-blueprint.mjs triage --from origin/main --to HEAD` 实跑输出：档位 A 增补 · requiresChange no；+5 ~0 -0）
- [x] 3.2 `openspec validate wanxing-ai-native-cloud-infra --strict`（`Change 'wanxing-ai-native-cloud-infra' is valid`）通过；`node scripts/check-product-blueprint.mjs changes --strict` 本 change 0 告警 0 违反（rebase 后基线上 3 处违反全部来自 origin/main 既有 change `agent-rbac-entry-identity`，非本 change 引入）
## 实现与验证（2026-12-26）

- [x] 4.1 运行面 Runtime Plane v1（fd-wanxing `3bcb309`，docs/runtime-plane.md + contracts/wanxing-runtime.v1.json）：workload 一次声明/稳定入口/重指向、统一 workload 视图 + pause/resume/retire 审计、租约心跳/过期回收 + 租户配额、公有云/私有化同形契约（缺能力显式 501 `CAPABILITY_NOT_AVAILABLE`）
  - 验证：`npm test` 582 pass / 0 fail / 3 skipped（585 tests，含 `scripts/test-runtime-plane.mjs` 5 场景）；`npm --prefix wanxing-web test` 171/171 pass，`npm --prefix wanxing-web run build` 通过；本地 PostgreSQL 真库 DDL + 运行面端到端 smoke `PG_SMOKE_OK`（observer.runtime_* 五表 + 入口/租约/配额/生命周期）
- [x] 4.2 生产上线与线上/私有化实测（fd-wanxing images run `51845511942` 绿；fd-infra-deploy `07bb434d` → gitee → ArgoCD sync 成功；observer/facade/web 三镜像 `sha-3bcb309` 1/1、1/1、2/2）
  - 线上（public-cloud）：声明 `facet-runtime`(agent-service) 与 `fd-mcp-gateway`(mcp-tool) → online/healthy；稳定入口实际转发返回 200（X-Wanxing-Workload/Lease-Id/Invocation-Id 存在，lease 自动释放 `leaked_active=0`）；`facet-runtime` pause→入口 503 WORKLOAD_PAUSED→resume→200，审计事件 actor/reason 落库；租户配额 `prod-smoke` 并发 1：第 2 条租约 429 TENANT_QUOTA_EXCEEDED + Retry-After 1，跨租户仍 201；TTL 1s 租约 7s 后 auto-expired + reclaimed_at + leaked_active=0，迟到 heartbeat 409 LEASE_NOT_ACTIVE
  - 私有化：本机 `WANXING_DEPLOYMENT_MODE=private WANXING_DISABLED_CAPABILITIES=tenant_quotas` 启动 observer，同一 workload 视图 shape 与公有云完全一致；quota GET/PUT 返回 501 `CAPABILITY_NOT_AVAILABLE`（"此部署不具备 tenant_quotas 能力"）；租约/入口仍可用
  - 可见面：`https://wanxing.finddatatech.cloud/` title「萬星 · AI 原生云端基础设施」，ConsoleView bundle 含「AI 运行面」与 `runtime-workloads-panel`
- [x] 4.3 蓝图故事状态回写：`wanxing.yaml` v4 → v5，上述 5 条故事 draft → ready（当前已验证上线）
