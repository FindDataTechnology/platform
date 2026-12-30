# Tide 验证体系：测试绑定蓝图 + CI 截图录屏 + 迭代回写（2026-12-30）

## 一句话

把「测试 → 蓝图故事场景 → CI 截图/录屏 → 迭代记录/客户证据包 → 看板可见面」做成 fail-closed 的固定环节：CI 每次运行自动产出 `tide-verification-evidence` artifact，Tide 侧 `ingest` 把真实 CI 结果固化进仓库迭代目录与蓝图 sidecar，并把这条要求写进 Tide 写代码原则。

## 本次解决的问题

1. **旧测试和蓝图脱节**：仓内测试很多，但不知道哪条测试证明了哪个蓝图故事的哪个验收场景；蓝图故事说「已验证」缺少可追溯证据。
2. **CI 只留文字日志**：功能迭代后没有截图/录屏，用户无法直接看到「这次迭代之后软件实际长什么样」；测试通过与否只停留在 CI 日志里。
3. **验证不是长期机制**：过去验证是一次性动作，没有迭代目录、没有历史索引、没有客户证据包，也没有固定的 `ingest` 回写入口。
4. **写代码原则缺失**：新增/修改测试时没有强制要求绑定蓝图场景、在 CI 中留证并回写验证记录。

## 机制落地

- **验证清单与 fail-closed 校验**：新增 `verification/verification.yaml`，登记 `blueprint / story / scenario` 到测试文件/用例的绑定与 `evidenceMode`（`mock|mixed|real`）；`scripts/tide-verification.mjs validate` 对未知蓝图/故事/场景、缺失测试文件、重复场景绑定、mock/mixed 缺 note 一律拒绝。
- **本轮 6 条绑定**（全部 `evidenceMode: mock`，均带说明）：
  - `evidence-bundle-validation` → `us-tide-verify-evidence-bundle.A1`（`lib/verify-evidence-bundle.test.mjs`）
  - `evidence-bundle-customer-board-api` → `us-tide-verify-evidence-bundle.A2`（`facet/verify-evidence-bundle-route.test.mjs`）
  - `sprint-central-verify-ci-lease` → `us-tide-fast-sprint-central-verify.A2`（`test/sprint-central-verify.test.mjs`）
  - `verification-loop-core` → `us-tide-verification-evidence-loop.A1`（`lib/tide-verification.test.mjs`）
  - `verification-loop-route` → `us-tide-verification-evidence-loop.A2`（`facet/tide-verification-route.test.mjs`）
  - `verification-loop-browser` → `us-tide-verification-evidence-loop.A3`（`e2e/tide-verification-evidence.spec.js`，`visual: true`，强制截图+录屏）
- **CI 固定环节（`.github/workflows/ci.yml`）**：
  - `gates` job：`Verification manifest (tests <-> blueprint stories)` 硬闸；`Verification mapped node tests (evidence)` 生成 node 原始证据，上传 `verification-node-raw`。
  - `e2e` shard 1：`PW_VERIFY_EVIDENCE_DIR` 证据模式（`screenshot: on`、`video: on`）只跑清单中的浏览器 spec，归一化路径后上传 `verification-browser-raw`。
  - 新增 `verification-evidence` job：下载两类 raw artifact，执行 `sync` 生成 `tide-verification-evidence` artifact（迭代记录、客户证据包、截图/录屏、摘要），写 job summary；`sync` 失败则 job 失败。
- **迭代同步与回写**：`lib/tide-verification.js` + `scripts/tide-verification.mjs` 支持 `validate / browser-specs / run-node / rewrite-report / sync / verify / ingest`；`sync` 固化附件 sha256/bytes、生成 `verification/iterations/<id>/`（`iteration.json`、`iteration.md`、`bundle.json`、`bundle-spec.json`、`customer-view.json/html`、`artifacts/`）、更新 `verification/iterations/index.json` 与 `product-blueprints/tide.evidence.json` sidecar `criteriaHash`；失败/缺失场景会撤掉旧 sidecar 证据。
- **看板可见面**：`#/tide?view=evidence` / `/api/tide/evidence-bundles` 消费客户证据包；`/api/tide/evidence` 补 `.webm` MIME；新 e2e 真实渲染客户证据页并产出截图+录屏。
- **写代码原则与文档**：`docs/tide/development-philosophy.md` 升 v1.3 新增「写代码原则（强制）：测试绑定蓝图，CI 留存证据并回写验证迭代」；新增 `docs/tide/verification-evidence.md`；`docs/tide/fast-sprint.md` 增加验证证据闭环小节；`product-blueprints/tide.yaml` 升 v67 新增故事 `us-tide-verification-evidence-loop`（A1/A2/A3）。

## 提交索引（gitee/main）

| 提交 | 内容 |
| --- | --- |
| `c2934f13aa` | 验证闭环核心：`lib/tide-verification.js`、CLI、清单、测试、Playwright 证据模式、CI 固定环节、文档与原则、蓝图 v67 |
| `8ce291f3f7` | 本地样例迭代 `verification/iterations/local-20261230-evidence-loop`、索引与蓝图 sidecar |
| `3f7448bf5e` | 验证测试中避免字面量外部 CI 路径（通过 gitee pre-push 的 workspace 绝对路径检查） |
| `9f275cb1b3` | 重新生成 `rbac/services/facet-host.json`（补 connector ability 路由，修复公开 CI unit shard 8 清单过期） |
| 本轮文档提交 | 真实 CI 迭代记录 `verification/iterations/ci-52673391903/` 与本文档 |

## 真实 CI 验证证据

- **第一次公开 CI run `52671533241`**（快照 `e6310bb4`，基于 gitee `3f7448bf5e`）：
  - `verification-node-raw` 已上传（5 个绑定全部 ok）；`verification-browser-raw` 已上传（1 个 playwright spec + 截图 `test-finished-1.png` 111KB + 录屏 `video.webm` 161KB）；`verification evidence (iteration record + customer bundle)` job **success**，artifact `tide-verification-evidence` 校验 6/6 场景通过。
  - 整体 run 失败原因仅 `unit (shard 8/8)`：① 宿主路由清单 `rbac/services/facet-host.json` 对并行新增的 `/api/connector/ability`、`/api/connector/providers` 过期（`HOST_WIRE_CHECK FAILED`），已由 `9f275cb1b3` 重新生成；② `managed kernel restarts after an unexpected exit` 出现 `EADDRINUSE` 端口冲突（flake）。
- **最终公开 CI run `52673391903`**（公开 main 快照 `9ea3b04e`，基于 gitee `9f275cb1b3`，https://github.com/FindDataTechnology/platform/actions/runs/52673391903）：**18/18 job success**，`conclusion=success`——lint/contracts/typecheck/locales/build、dsh contracts、ci tier plan、全部 8 个 unit shard、unit 覆盖率、4 个 e2e shard、e2e 聚合门禁，以及 `verification evidence (iteration record + customer bundle)` 全部通过。
- **已 ingest 的真实 CI 迭代**：`verification/iterations/ci-52673391903/`
  - `iteration.json`：`iterationId=ci-52673391903`、`commit=9ea3b04e8b06ff5a84baa2f334271e3a7f3c1b39`、`runId=52673391903`、`runUrl` 指向上述 GitHub Actions run；`verdict=pass`。
  - `summary`：6/6 场景通过（3 个故事），`bundleCustomerVisible=true`。
  - `artifacts/`：5 份绑定测试 TAP 日志 + `verification-loop-browser/01-screenshot.png` + `02-video.webm`（客户可见），全部附件带 sha256/bytes 固化。
  - `verify --iteration-dir verification/iterations/ci-52673391903`：`ok=true, errors=[]`。
- **本地验证**：
  - `node --test lib/tide-verification.test.mjs` → 10/10 pass；`node --test facet/tide-verification-route.test.mjs` → 1/1 pass；`node --test test/rbac-host-wire.test.mjs` → 4/4 pass。
  - `node scripts/tide-verification.mjs validate` → ok，bindings 6，browserSpecs `["e2e/tide-verification-evidence.spec.js"]`。
  - `node scripts/check-product-blueprint.mjs product-blueprints/tide.yaml --strict` → OK，59 stories，version 67。
  - 本地 Playwright 证据模式 `npx playwright test e2e/tide-verification-evidence.spec.js --project=fast` → 1 passed（44s），产出截图与录屏；本地 sync 样例 `verification/iterations/local-20261230-evidence-loop` 6/6 pass。

## 长期记录与后续

- 每次 CI 运行自动产出 `tide-verification-evidence` artifact；落地/发布收尾用 `scripts/tide-verification.mjs ingest --repo FindDataTechnology/platform --run-id <id> --commit <sha>` 写回仓库迭代目录、索引、sidecar 与看板客户证据页。
- 蓝图或场景文本变更会使 sidecar `criteriaHash` 失效；修改蓝图必须同步补充/更新 `verification/verification.yaml` 绑定与测试，再跑 CI 生成新证据。
- 本轮只完成机制、6 条核心绑定与一个完整真实 CI 样例；下一步按 `docs/tide/verification-evidence.md` 第 8 节「历史测试补挂」逐步把其他项目旧测试挂到蓝图故事，视觉相关场景补 playwright 用例并标 `visual:true`，并用 `verification/iterations/index.json` 巡检空白场景。