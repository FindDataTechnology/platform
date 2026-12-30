# Tasks: deploy-plane-convergence

## 1. 本仓验收载体（可落地部分）

- [x] 1.1 新增 `scripts/wanxing-deploy-convergence-probe.mjs`：真跑兄弟仓 `fd-wanxing` 的 PG 数据面（真实 observer/facade SQLite 账本写旧数据目录、真实 `scripts/import-wanxing-pg.mjs` 迁移、真实 observer Express 应用以 `WANXING_PG_URI` 读回）+ 本机临时 PostgreSQL 集群（`initdb`/`pg_ctl`，role=`wanxing` / database=`wanxing_probe` / schema `facade`+`observer`+`stats` 逻辑隔离）；`A1` 判迁移可读/重启不回退/旧库兼容；`A2` 两段式：降级段（PG 端口不可达 + 上游 registry 不可达）判 `/healthz`=200、`/readyz`=503（reasons 点名 store/stats_store/registry）、`/metrics`=200（up=1 ready=0，不伪造 lease/queue 数值），正常依赖段（临时 PG + 1 活跃租约 + 两 cell 排队最新快照合计 5）判 `/readyz`=200、`/metrics` 暴露 `wanxing_active_leases 1` 与 `wanxing_queue_depth 5`；缺实现/依赖/二进制或断言失败具名非零退出，不 skip
- [x] 1.2 扩展 `scripts/test-wanxing-runtime-stories.mjs`：新增 `us-wxr-deploy-convergence.A1` / `.A2` 判据与 `runDeployConvergenceScenario`；`resolveFdWanxingRoot({ feature: "deploy-convergence" })` 校验检出确含 PG 数据面文件（`lib/pg-env.js`、`lib/pg-sync.js`、三份 `scripts/sql/*.sql`、`scripts/import-wanxing-pg.mjs`）、`node_modules/pg`、`/readyz`+`/metrics`（`wanxing_active_leases`/`wanxing_queue_depth`）与 stats 降级实现（`degraded`/`pending`）；缺则换下一个候选/临时克隆检出**部署面收敛落地提交 `e0f7e2c`**（`FD_WANXING_DEPLOY_CONVERGENCE_COMMIT`；`d88d9f9` 早于 fd-wanxing sprint-1798607877488，没有这些实现）
- [x] 1.3 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 声明）、`specs/deploy-plane-convergence/spec.md`、`proposal.md`/`tasks.yaml`/`tasks.md`/`.openspec.yaml`；补齐蓝图 `links.changes` 指向却不存在的 change `deploy-plane-convergence`（不改蓝图本身，故事仍为 `status: ready`）

## 2. 验证（真实运行）

- [x] 2.1 `node scripts/check-story-acceptance-decl.mjs deploy-plane-convergence` → `deploy-plane-convergence: 2 scenario declaration(s) valid`（exit 0）
- [x] 2.2 `openspec validate deploy-plane-convergence --strict` → `Change 'deploy-plane-convergence' is valid`（exit 0）
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-deploy-convergence --scenario A1` → `pass us-wxr-deploy-convergence.A1`（exit 0；真跑临时 PostgreSQL 17：旧 SQLite 3 事件 + 1 设备迁入 role=wanxing/db=wanxing_probe/schema facade+observer+stats（public 零表），新版本经 PG 读回一致、第二个全新进程重启不回退、旧 SQLite 目录仍可读）
- [x] 2.4 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-deploy-convergence --scenario A2` → `pass us-wxr-deploy-convergence.A2`（exit 0；fd-wanxing `e0f7e2c` 落地后复跑转绿：降级段 /healthz=200、/readyz=503 具名、/metrics=200（up=1 ready=0，不伪造 lease/queue 数值）；正常依赖段 /readyz=200、/metrics 暴露 `wanxing_active_leases 1` 与 `wanxing_queue_depth 5`）
- [x] 2.5 钉住提交复验：临时克隆 fd-wanxing 并 `git checkout --detach e0f7e2c`（复用主检出 node_modules），`wanxing-deploy-convergence-probe.mjs <tmp> A1` 与 `A2` 均 `ok`（exit 0）
- [x] 2.6 `node --check scripts/wanxing-deploy-convergence-probe.mjs && node --check scripts/test-wanxing-runtime-stories.mjs && git diff --check` → 语法/空白全过（exit 0）
- [x] 2.7 `node scripts/check-product-blueprint.mjs product-blueprints/wanxing-runtime.yaml` → OK（蓝图未改）；`node --test lib/story-evidence-decl.test.js lib/story-acceptance-audit.test.js` → 13/13 通过

## 3. 外部前置（不在本工作树，已完成/待办如实记录）

- [x] 3.1 **fd-wanxing 已落地**（不在本工作树）：fd-wanxing sprint-1798607877488「万星部署面收敛（三切片）」pkt-001 `eac0e3f`（`/readyz` + `/metrics` + liveness 与依赖解耦）与 pkt-002 `70c48ba`（统计落 PG、PG 不可用降级不崩、SQLite→PG 迁移）已集成并落 origin/main `e0f7e2c`（2026-12-30 15:21）；A1/A2 即对 `e0f7e2c` 真跑。迁移仍是显式离线脚本，A1 按「先迁移脚本、再以 WANXING_PG_URI 启动新版本」建模
- [x] 3.2 **fd-infra-deploy**（不在本工作树，已落地）：`fd-infra-deploy` 提交 `acf5c4e4`（推 github/main，mirror-to-gitee 同步，ArgoCD `all-services-prod` sync Succeeded）把 `wanxing-observer.yaml` / `wanxing-facade.yaml` 的 `readinessProbe` 由 `/healthz` 切到 `/readyz`（两清单未设 livenessProbe，liveness 语义由 `/healthz` 单独承担）；同提交把两个镜像滚到 `fd-wanxing@546df88`（images run 52806100011 绿，`sha-546df88` 由 hkccr 经 relay 复制到 ccr）。prod 验收（2026-12-31 02:15 CST）：两 Deployment rollout 成功且 ready=1/1；port-forward 实测 observer `/healthz`=200、`/readyz`=200（store/stats_store backend=postgres、registry ok）、`/metrics`=200 且暴露 `wanxing_active_leases 0`/`wanxing_queue_depth 3`/`wanxing_leases_released_total 346` 等；facade `/healthz`=200、`/readyz`=200（store/sub2api/registry/packs）、`/metrics`=200。ArgoCD 剩余 OutOfSync 仅无关资源 `Deployment/fd-open-data-crawl-runner`。
- [x] 3.3 不在本仓（`paas`）重复实现 fleet-observer / wanxing-facade 或 PG 数据面；不修改兄弟仓 `fd-wanxing` / `fd-infra-deploy`；不改 `product-blueprints/wanxing-runtime.yaml`（不手改 verified）；不读本机生产凭据、不触网

## Workflow follow-up

- A1/A2 已全绿：可执行 `openspec archive deploy-plane-convergence --yes` 并把
  `specs/deploy-plane-convergence/spec.md` 合并进 `openspec/specs/deploy-plane-convergence/spec.md`（本包不代跑，留给集成/归档流程）；
  故事 status 保持 ready，由 Tide gate/证据链判定 verified。
