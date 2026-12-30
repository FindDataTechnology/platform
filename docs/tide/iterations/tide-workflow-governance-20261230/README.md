# Tide 流程治理 + fast-sprint 集中验证收尾（2026-12-30）

## 一句话

把 Tide 的流程治理从「模板建议」落成运行时硬约束，并给 fast-sprint 补上「整批一次集中验证 → 证据 JSON 落仓 → 才允许进 main」的闭环；公开仓库 `FindDataTechnology/platform` 的全量 `ci.yml` 基线已修复并可发布新快照，fast-sprint 的默认集中验证 workflow 切回全量 `ci.yml`，真实 GitHub Actions 端到端已重新跑通（详见下方验证记录）。

## 本次解决的问题

1. **流程靠模型自报、没有硬约束**：状态推进、完成证据、worktree 生命周期、CI 与发布门禁没有统一裁决点，快速开发时容易跳步。
2. **fast-sprint 各跑各的**：每个工作包自己跑验证、自己合入/落地，没有整批 GitHub CI 结论，也没有把回执写进仓库，事后无法复核。
3. **公开快照 CI 长期红灯**：公开仓全量 `ci.yml` 存在多个基线失败（快照态测试、manifest/locale/design-lint、RBAC 策略数量、e2e 夹具 work store 等），导致集中验证只能退到专用 workflow。
4. **缺长期记录**：改动散落在提交和会话里，没有迭代记录、蓝图版本说明与可追溯验证证据。

## 机制落地

- **运行时硬约束（workflow governance）**：状态与完成证据由运行时裁决（不依赖 `SPRINT_RESULT: DONE` 自报）；worktree 租约/回收/磁盘保护；批次 CI 留证（`tide-ci-run/1`）；`facet sprint release` 显式审批 + `--land` 才推 main；`autoLand=true` 判非法；治理模板与可读 playbook 见 `docs/tide/workflow-governance.md`。
- **fast-sprint 批次集中验证（centralVerify）**：`modes/fast-sprint/mode.json` 声明 `execution.centralVerify`（command、timeoutMs、batchSize、required），冻结进 modeSnapshot；单包只合入集成分支并做 `git diff --check`，不逐包跑全量 CI；累计达到 batchSize 或 run 收尾时整批合并到基于最新远端 main 的 landing 树，只跑一次集中验证；通过后先提交 `docs/tide/sprints/<sprintId>/central-verification-<batchId>.json` 证据再推 main；失败/超时 main 不前进、记录原因且不重复轰炸 CI。
- **默认 workflow 切回全量 `ci.yml`**：`scripts/tide-sprint-central-verify.mjs` 与 `facet/cli/sprint-commands.mjs` 默认 `ci.yml`（lint/typecheck/locales/build + 8 个 unit shard + 4 个 e2e shard + e2e 聚合覆盖率门禁）；旧专用 `tide-sprint-verify.yml` 仅保留为显式 `--workflow` / `TIDE_CENTRAL_VERIFY_WORKFLOW` 回退。
- **公开仓库 e2e 门禁加固**：e2e 聚合 job 在 artifact 下载后做路径归一（兼容 download-artifact 嵌套解包），job 日志恢复兼容 logs API 返回 zip 归档（PK 头解包）；工作簿 work-store 在显式 `PLATFORM_ALLOW_SQLITE_TESTS=1` / `FACET_ALLOW_LOCAL_WORK_STORE=1` 测试夹具开关下允许选择本地 SQLite（e2e 独立服务不再因缺 PG URL 启动失败），生产默认仍强制 PostgreSQL。
- **文档与蓝图**：更新 `docs/tide/fast-sprint.md`、`docs/tide/workflow-governance.md`、`docs/tide/sprints/tide-central-verify-github-ci-20261230/README.md`、`packs/tide-guide`（1.68.0，含 `tide-sprint` 参考文档与 manifest/dashboard 同步）；`product-blueprints/tide.yaml` 升 v66 记录本轮验证与迭代记录（v65 为并行合入的 coding pack over facet dispatch 故事）；`product-blueprints/facet-core.yaml` 保持 v40 并补齐 v40 history。

## 提交索引（gitee/main）

| 提交 | 内容 |
| --- | --- |
| `0874cab315` | Tide 流程治理硬约束、worktree 租约、批次 CI 回执、显式发布与 mode playbook |
| `0b6e42fcd5` | fast-sprint centralVerify 内核、证据落仓、CLI 接线与测试 |
| `62c21a6025` | 公开快照基线修复：manifest/locale/design-lint/快照态测试/RBAC 与市场注释/CLI 体积护栏 |
| `95f1c10412` | 公开快照可移植性修复：跨平台 worktree/clonefile 断言、marketing 脚本快照容忍、e2e telemetry 阈值、worktree 创建正则等 |
| `96d236a644` | 清理公开快照禁用词（文档中的内部部署仓名改为通用描述） |
| `ee9f7a36a5` | 默认集中验证 workflow 切回 `ci.yml`；tide-guide 1.68.0；`ciyuan` 内置能力登记；蓝图 v64 |
| `15cd20201f` | RBAC 策略种子测试对齐 34 条策略；e2e 聚合 job artifact 路径归一与 zip 日志恢复 |
| `fcb469d510`（变基后 `35e92f431c`） | e2e 夹具 work-store 显式 SQLite 开关修复与单测 |
| `e30187cacf` | 公开快照 e2e 基线修复：fleet query 路由桩、builtin ledger 夹具、品牌标题与 workspace 权限断言 |
| `b83c90c0d1` | 清理公开快照禁用词（ability 生产实证文档内部部署仓名改为通用描述） |
| `fb90d9b8fe` | 重新生成 `rbac/services/facet-host.json`（补 /api/ability-inventory 读路由） |
| `9ceb658bc7`（并行合入） | dashboard RBAC gate + personal workbench；同时把 tide telemetry 读路由收进 `rbac/services/facet-host.json`，与本轮 `fb90d9b8fe` 一起修复 unit shard7 |
| `3ba100cf05` | 给 `packs/model-training/manifest.json` 补完整 `i18n.en` overlay（name/description/notes/guide 三步/两条 skill description），修复 unit shard6 |
| `f8cf8bd200` | 公开快照 gitleaks allowlist：`samples/verification/keys/test_ed25519_private.pem` 是确定性测试密钥 |
| `adf2398a04` | Dockerfile facet COPY 补齐并行提交新 import 的 `facet/dashboard-rbac.js` 与 `facet/workbench-routes.js`（`check-facet-image-modules` 93/93，CI lint 前置阻断） |
| `3398d667c8` | 公开快照禁用模式修复：`docs/verification/cross-machine-evidence.md` 的 Tailnet 私网 IP 改为脱敏描述 |
| `f97b448ca6` | batch-4 真实 `ci.yml` 暴露的 unit shard4/5/8 基线修复：`pack-dashboard-spec` 期望补 `requiredGroups`；`tide-run-backlog` / `tide-landing-truthful` / `test-ship-readiness` 适配 preview 侧分支 checkout 与 `origin/main`；`audit-archive-packaging` 仅白名单两个确定性验证样例 PEM；`serious-text` 数据与测试收敛为 3 pack / 9 ability（`backing.packs` 与 `packBindings` 一致） |
| `d69bc80054` | `test/rbac-host-wire` 放宽 /api/rbac 控制面计数（12 条写路由）并保留「所有未映射写路由必须是 /api/rbac」语义 |
| `27313455e7` | batch-5 聚合门禁暴露 `facet-pack-dashboard-ia` 403：e2e 的 SQLite 夹具没有 PG，`facet/index.js` 仍把不可用的 `rbacStore` 传给 pack dashboard 路由，authorizer 降级返回 403；改为仅 `rbacPool` 存在时注入 `rbacStore`（生产 PG 下保留 RBAC 闸，无 PG 夹具保持公共静态看板行为） |
| `33db5bda34` | batch-6 快照前置拦截：并行提交 `55bee10638` 的 `samples/verification/research-lean-proof/README.md` 写了 Windows admin 的 Tailnet 私网 IP，改为脱敏描述后快照通过 |
| `a422f8816b` | batch-7 真实 lint 门禁暴露 Biome error：并行 `3e849f740c` 的 `web/src/components/domain/AbilityPortfolioBoard.tsx` summary `useMemo` 带了未使用的 `registry` 依赖（`useExhaustiveDependencies`）；移除后本地 `biome check .` exit 0（0 error / 141 warning） |
| `6acad5e8e3` | batch-8 真实 lint 门禁暴露 `check-facet-image-modules` 失败：并行 `86a5f5177c` 的 dispatch kernel 新增 import `facet/dispatch-kernel-routes.js` 未加入 Dockerfile facet COPY（`Dockerfile` 补该文件后本地 `check-facet-image-modules` 94/94）；该提交同时带入已回填 batch-2..7 记录的 fast-sprint/sprint README 与 tide 蓝图 v66 |
| `435abbd907` | batch-9 快照前置拦截：并行 `27c355fb32` 的 `docs/verification/cross-machine-evidence.md` 新增 Tailnet 私网 IP（100.64.0.2 等），脱敏后快照通过；同时带入并行 `c9b877c94e`（dispatch ledger 健康监控） |
| `195635452a` | batch-10（verified commit `435abbd907`，快照 `708fe2ef1`，run `52655788453`）lint 通过后暴露 3 个 unit shard 基线：①shard2 `facet/mcp-catalog-local.test.mjs` 仍断言 `fd-memory` 最后由 `memory` pack 声明，而并行 `model-training` 也声明了 `fd-memory`（改为按 registryName 收集声明者集合并断言 memory/knowledge 在列）；②shard2 `test/development-modes.test.mjs` 在临时 repo 夹具里只有 `modes/<id>` 却被 `resolveDevModesDir` 的 `hasDevModes` 判定为缺 fast-sprint 后回退到内置 repo（改为显式 repoRoot 下有 `modes/` 目录就认它，只有业务仓无 `modes/` 才回退内置）；③shard7 `test/tide-run-backlog-resume.test.mjs` 仍读兼容门面 `server/tide-dispatch.js` 匹配 settle 段，而并行 `86a5f5177c` 已把内核移到 `packages/facet-runtime/src/dispatch.js`（改读新内核文件）；本地三文件 85/85 通过，该 run 按约定取消 |
| `433ad465de` | shard4 `rbac-host-wire-gen --check` 报 `facet-host.json`/`rbac-host-routes.js` STALE（并行 dispatch kernel 与 alert ack API 新增读/写路由）；重新生成 host wire（actions 1010→1017，writes 481→482，reads 532→535），`test/rbac-host-wire.test.mjs` 4/4 通过 |
| `6845344dba` | 为并行 `ab8428e753`/`c44f46e4a6`（alert delivery/lease reclaim）新增路由再生成 rbac host wire（actions 1018/writes 483/reads 535），`test/rbac-host-wire.test.mjs` 4/4、`rbac-host-wire-gen --check` OK |
| 本轮文档提交 | 迭代记录、fast-sprint/central verify 文档回填、tide 蓝图 v66 最终结果（batch-11 17/17 success、公开快照、activeSha） |

## 公开快照 CI 基线修复清单

- 快照态缺 `openspec/changes/**` / `docs/rbac-service-onboarding.md` 时相关测试跳过或合成 fixture（market 实体/垂直目录/行业模板/operator patrol/marketing egress/signal-to-lead/RBAC onboarding 与 enforce 扫描告警过滤）。
- `lib/capability-loop*.test.mjs` 显式 `FACET_WORK_STORE_BACKEND=sqlite`；`fleet-cadence-view` 修正 store override 动态 import 顺序。
- `builtin-pack-bootstrap` / `domain-mcp-pack` 预期数量随内置 pack 与技能变化更新；`mcp-catalog-local` 使用随包 server 固定列表。
- Linux runner 新树合并缺 git identity：`lib/facet-work-git-delivery.js` merge 注入 `GIT_AUTHOR_*` / `GIT_COMMITTER_*`。
- 公开快照 `ci.yml` lint：`lib/builtin-capabilities.json` 给 `ciyuan` 标注 `annotated` face；`scripts/rbac-policy-seed.test.mjs` 策略计数 15→34。
- e2e：`server/facet-work-cell.js` 在 `PLATFORM_ALLOW_SQLITE_TESTS=1` 夹具开关下选择本地 SQLite；e2e 聚合 job 归一 artifact 路径并兼容 zip 日志恢复；e2e 报告缺失/payload 为空会由聚合门禁明确拒绝，不再假绿。
- batch-4 真实 `ci.yml`（公开快照 `d038de9058`）暴露的 unit 基线失败与修复：`lib/pack-dashboard-spec.test.mjs` 未跟上 `requiredGroups` 键（`f97b448ca6`）；`test-tide-landing-truthful` 正例在 preview checkout 无本地 main 引用时回退 HEAD，且 `deliveryLandedOnMain`/`deliveryShaOfTask` 默认 mainRefs 不含 `origin/main`（`f97b448ca6`）；`test-ship-readiness` clean negative control 在 preview 侧分支（领先 upstream 1 个快照提交）误红（改为在独立干净 fixture 上跑）；`audit-archive-packaging` 命中确定性验证样例私钥与历史（精确路径白名单 private/public PEM，其它私钥仍红）；`domainsRender` 仍按 2 pack / 8 ability 断言，而并行 `9ceb658bc7` 已给 serious-text 增加「文本引擎工作台」与 `literature-evidence-search`（数据与断言收敛到 3 pack / 9 ability，并补 `backing.packs`）；`test/rbac-host-wire` 未映射写路由阈值 8 被新增 /api/rbac 控制面路由（12）超过（`d69bc80054`）。
- e2e 测试夹具与路由桩对齐（公开快照 run `52627635236` 暴露的 42 个 shard2 失败 + shard 其它红用例）：
  - `web/src/pages/FleetsPage.tsx` 自 `0e93122769` 起请求 `/api/fleets?includeArchived=1`，13 个 spec 共 26 处 `page.route("**/api/fleets", ...)` 的 glob 不匹配带 query URL；统一改为 `/\/api\/fleets(\?.*)?$/`（保留既有的 GET/POST 分发语义），覆盖 `fleets`、`fleet-hub`、`fleet-memory-policy`、`fleet-run-concurrency`、`fleet-ops-canvas`、`team-directory`、`fleet-console`、`command-palette*`、`unify-run-now-view`、`copilot-surfaces`、`pack-declared-surfaces`。
  - `e2e/facet-shell-server.mjs` 原先断言 `installed_packs` 恰好 2 行并在多出 9 个内置 pack 时直接 `exit(1)`，导致 `mcp-local` 插件安装步骤从未执行、目录页为空；改为校验两条 fixture 行都存在（允许 source=builtin 的 boot 行并打印清单），不再误杀插件安装。
  - `e2e/facet-pack-dashboard-ia.spec.js` 的 `/api/mypacks` 与列表断言从「恰好 2 个」改为「两条 fixture 均在 + 其余行只能 source=builtin + 列表行数等于 API 行数」；`e2e/facet-shell.spec.js` 标题断言对齐当前品牌「千面 FACET」。
  - `e2e/fleets.spec.js` 对齐当前产品契约：归档舰队的默认列表隐藏、`includeArchived=1` 可取回；跨 owner 写返回 403、cell admin 保持写权限（`assertFleetWrite` 的 `owner || isAdmin`）。

## 验证证据

- 公开快照 `85997ffd2`（基于 gitee `b83c90c0d1`）对应的 `ci.yml` run `52638639107`：**failure，但 15/17 个 job 成功**——lint/contracts/typecheck/locales/build、dsh contracts、unit shard 1/2/3/4/5/8、4 个 e2e shard 全部 success，且 e2e 聚合门禁 `e2e (all shards — flake budget + lane coverage)` success（证明本轮 13 个 spec 路由桩/`facet-shell-server` 夹具/归档权限断言修复生效）；仅剩两个单测红灯：unit shard 6 报 `packs/model-training/manifest.json: i18n.en overlay missing`（`3ba100cf05` 补齐），unit shard 7 报 `STALE rbac/services/facet-host.json`（`fb90d9b8fe` + 并行 `9ceb658bc7` 重新生成清单，含 `/api/ability-inventory` 与 `/api/tide/eval/run` 等新读路由）。
- gitee/main `d69bc80054`（含并行 `00bdd96d3a`、`673f5ef370`、`860ff7e061` 等提交；后续并行 `3e849f740c`、`6c8a29f560`、`55bee10638`、`e4eebef729`、`836c0ff2ce`、`86a5f5177c`、`c681da7059` 已随 batch-9/batch-10/batch-11 纳入验证（含 `50f6e5209c`、`27c355fb32`、`c9b877c94e`、`68fc9bee79`、`3a60f2a2cb`、`11cf43434a`））上，`rbac-host-wire-gen.mjs --check`、`test-official-locale-gate.mjs`、`check-product-blueprint --strict`、`check-mode-docs`、`check-builtin-inventory`、`check-tide-skill-sync` 均本地通过；`npm run lint` exit 0（0 error / 141 warning）。
- 第一次默认 `ci.yml` 端到端预览 run `52642648545`（verified commit `c639f52ba0`，快照 `a9d1d61cb6`）：`ci tier plan`/`dsh contracts` success，`lint → contracts → typecheck → locales → build` 在 `check-facet-image-modules` 步失败——并行合入的 `facet/dashboard-rbac.js`、`facet/workbench-routes.js` 未进入 Dockerfile facet COPY（facet 角色会启动失败）；脚本按取消收尾（`conclusion=cancelled`, `ok=false`）并完成 preview 分支/快照/本地 ref 清理。修复提交 `adf2398a04` 补齐 Dockerfile 后，`check-facet-image-modules` 93/93、`npm run lint`（0 error/141 warning）、`npm run typecheck`、`npm run check:locales`、`npm run web:build:e2e` 及 lint job 余下全部脚本本地通过。
- 第二次快照预览在 `make-public-snapshot` 的 forbidden-pattern 扫描被拦：并行文档 `docs/verification/cross-machine-evidence.md` 暴露 Tailnet 私网 IP（`100.64.0.10`），修复提交 `3398d667c8` 脱敏后重新生成快照通过。
- 真实集中验证脚本默认 `ci.yml` 端到端诊断：batch-4（verified commit `3398d667c8`，快照 `d038de9058`，run `52644759382`，https://github.com/FindDataTechnology/platform/actions/runs/52644759382）lint/dsh/unit shard2,3,6,7/e2e shard1,2,4 成功；unit shard1 报 rbac-host-wire 控制面计数、shard4 报 pack-dashboard-spec 与 landing-truthful、shard5 报 ship-readiness、shard8 报 archive audit 私钥与 domainsRender 9≠8；据此修复并推送 `f97b448ca6` + `d69bc80054` 后，启动 batch-5。
- 真实集中验证 batch-5（verified commit `d69bc80054`，快照 `3fc3cdcbf`，run `52648954615`，https://github.com/FindDataTechnology/platform/actions/runs/52648954615）：**16/17 job success**——lint/contracts/typecheck/locales/build、dsh contracts、ci tier plan、全部 8 个 unit shard + unit coverage、全部 4 个 e2e shard 均 success（证明 shard1/4/5/8 修复生效）；唯一 failure 是 e2e 聚合门禁：`facet-pack-dashboard-ia.spec.js — 声明 dashboard 的 pack 有徽标与打开入口，且落到沙箱托管` 在 GET `/api/pack-dashboard/facet-shell-dash/` 收到 403（期望 200）。根因是 `9ceb658bc7` 给 pack dashboard 路由注入 `rbacStore` 后，e2e SQLite 夹具无 PG（`rbacPool=null`，`createRbacStore` 查询抛错），authorizer 返回 `rbac_store_unavailable`，路由却统一转成 403；修复提交 `27313455e7` 改为仅 `rbacPool` 存在时注入 `rbacStore`。修复后本地定向复验 `facet-pack-dashboard-ia.spec.js` 10/10 通过、`facet/pack-dashboard-routes.test.mjs` 14/14 通过。
- 真实集中验证 batch-6（verified commit `27313455e7`）在快照生成阶段被 forbidden-pattern 拦截（并行新提交 `55bee10638` 的 `samples/verification/research-lean-proof/README.md:43` 含 Tailnet 私网 IP `100.64.0.10`），未触发 CI；`33db5bda34` 脱敏。
- 真实集中验证 batch-7（verified commit `33db5bda34`，快照 `ec4c8273b`，run `52653951256`）：lint job 在 `biome check .` 报 1 个 error——并行 `3e849f740c` 的 `AbilityPortfolioBoard.tsx:173` summary `useMemo` 多列了 `registry` 依赖（`lint/correctness/useExhaustiveDependencies`，本地同报）；`a422f8816b` 移除多余依赖后本地 `biome check .` exit 0（0 error / 141 warning），并按脚本失败不重试约定取消该 run（`conclusion=cancelled`）后发起 batch-8。
- 真实集中验证 batch-8（verified commit `a422f8816b`，快照 `21d3eb237`，run `52654900860`）：lint job 通过 biome 后被 `check-facet-image-modules` 拦住——并行 `86a5f5177c` 新增的 `facet/dispatch-kernel-routes.js` 未在 Dockerfile facet COPY；`6acad5e8e3` 补齐后本地 `check-facet-image-modules` 94/94，并按失败不重试约定取消该 run 后发起 batch-9。
- 真实集中验证 batch-9（verified commit `6acad5e8e3`）快照阶段被 forbidden-pattern 拦截：并行 `27c355fb32` 的 `docs/verification/cross-machine-evidence.md:126` 写了 Tailnet IP `100.64.0.2` 与 `100.64.0.0/10`；`435abbd907` 脱敏后重新发起最终批次（含并行 `c9b877c94e`）。
- 真实集中验证 batch-10（verified commit `435abbd907`，快照 `708fe2ef1`，run `52655788453`）：lint/contracts/dsh、e2e shard1、unit shard1/5/6/8 通过；unit shard2/4/7 失败（mcp-catalog-local 多 pack 声明 `fd-memory`、development-modes 临时夹具 `repoRoot` 回退内置 modes、resume 测试仍读兼容门面而非新 dispatch 内核、rbac host wire 新路由 STALE）；修复 `195635452a` + `433ad465de` 后本地定向 85/85，并按失败不重试约定取消该 run。
- 真实集中验证 batch-11 最终复验：batch-11（verified commit `433ad465de`，快照 `82b2d73f8`，run `52658132410`，https://github.com/FindDataTechnology/platform/actions/runs/52658132410）：**17/17 job success**，`ok:true/status=passed/conclusion=success`，脚本耗时 1495584ms（约 24.9 分钟），exit 0——lint/contracts/typecheck/locales/build、dsh contracts、ci tier plan、4 个 e2e shard、8 个 unit shard、unit 覆盖率、e2e 聚合门禁全绿；并核验远端 preview 分支=0、dist-opensource/preview 为空。
- 最终公开快照与公开 main CI：公开快照基于最终 gitee/main（含 batch-11 后的 rbac host wire 更新 `6845344dba` 与本文档提交）生成并发布到 `FindDataTechnology/platform` main；公开 main 侧由全量 `ci.yml` 再验证（最终 run 记录见本次交付说明）。
- 运行态：`~/.facet/runtime/state.json` activeSha=`~/.facet/runtime/state.json` 收尾时抓取 activeSha=`ab8428e753`（已加载并行 dispatch/alert/benchmark 机制提交；docs 提交后泵继续跟随最新 main）（含 centralVerify 与公开 CI 修复）；`modes/fast-sprint/mode.json` v1.2.0 centralVerify command=`node scripts/tide-sprint-central-verify.mjs`, batchSize=6, timeoutMs=4200000, required=true。
- 本地验证：`node --test test/sprint-central-verify.test.mjs test/facet-sprint.test.mjs test/tide-workflow-governance.test.mjs test/development-modes.test.mjs` 72/72；`node --test scripts/rbac-policy-seed.test.mjs` 3/3；`node --test test/facet-work-cell.test.mjs test/facet-work-store.test.mjs test/platform-db-sqlite-fixture-gate.test.mjs` 28 pass / 0 fail；`node scripts/check-mode-docs.mjs`、`node scripts/check-builtin-inventory.mjs`、`node scripts/check-product-blueprint.mjs product-blueprints/tide.yaml --strict`、`node scripts/check-tide-skill-sync.mjs` 均通过。
- batch-4 后的定向本地复验：`node --test lib/pack-dashboard-spec.test.mjs scripts/test-tide-landing-truthful.mjs` 29/29；`node --test scripts/test-ship-readiness.mjs` 5/5；`node --test web/src/lib/domainsRender.test.ts scripts/test-archive-export-and-audit.mjs test/rbac-host-wire.test.mjs` 64/64；batch-5 后 `node --test facet/pack-dashboard-routes.test.mjs` 14/14，`FACET_SHELL_SKIP_BUILD=1 CI= npx playwright test e2e/facet-pack-dashboard-ia.spec.js --project=fast` 10/10。
- 本地 e2e 定向复验（预构建 web/facet dist，`FACET_SHELL_SKIP_BUILD=1 npx playwright test --project=fast`）：`facet-shell.spec.js` 44/44、`fleet-hub.spec.js`、`fleet-memory-policy.spec.js`、`fleet-run-concurrency.spec.js`、`fleet-ops-canvas.spec.js` 与 `team-directory.spec.js` 原失败用例均通过；`fleets.spec.js` 全文件 27 条用例均通过（25 条页面用例在定向运行通过，2 条 REST/ownership 用例在最终断言修正后复跑 2/2 通过）。

## 长期记录与后续

- 后续 fast-sprint 新规划 sprint 会在 `modeSnapshot.execution.centralVerify` 带上集中验证配置；批次通过后证据落 `docs/tide/sprints/<sprintId>/central-verification-<batchId>.json` 并随 main 提交。
- 当前生产泵运行态已加载 `ab8428e753` 及后续文档/rbac release；还未出现新的 fast-sprint 生产 sprint（现有运行多为 spec-driven workstream/历史批次），因此「生产新 sprint 自动写证据」留给下一次真实 fast-sprint 批次验证；机制侧已由单测、集成测试和真实 `scripts/tide-sprint-central-verify.mjs` 端到端覆盖。
- 若后续公开 CI 再次出现快照态失败：先查 `gh run view <id> -R FindDataTechnology/platform` 与失败 shard 日志，按「快照排除文件 → 测试容忍/合成 fixture」原则修，再 `make-public-snapshot --ref gitee/main` + `publish-ci-mirror.mjs` 发布新快照。