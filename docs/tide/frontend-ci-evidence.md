# 前端 CI 证据机制（frontend-evidence）

> 目标契约：`product-blueprints/frontend-solution.yaml` · story `us-frontend-ci-evidence`
> 验收场景 A1/A2；绑定见 `verification/verification.yaml` 的
> `ci-frontend-evidence-index-test`（A1）与
> `ci-frontend-evidence-aggregator-fail-closed-a2`（A2）。

## 为什么需要它

前端两条真运行 lane 已经会在 GitHub Actions 产出原始物料：

- `mobile-gates.yml`：三端路由对账门 + 390×844 真视口浅色/深色双跑（11 条手机路由）
- `app-e2e.yml`：Android / iOS 模拟器 Maestro 截图与走查录屏

但「下载 artifact → 手工整理 docs → 手写讲解 → 导入看板」是一次性动作，不能持续迭代，也不能给客户复用。本机制把整条链路做成 GitHub Actions + Tide 两段自动闭环：

```
push/PR → mobile-gates.yml ──┐
                             ├─ artifacts (30d)
push/PR → app-e2e.yml ───────┘
                                  │ workflow_run (completed) / workflow_dispatch
                                  ▼
              .github/workflows/frontend-evidence.yml
              scripts/frontend-ci-evidence.mjs sync
                • gh 发现 main 上最新成功的两条 lane
                • 下载 artifact，校验 schema/判词/sha256/bytes/过期时间
                • 复用旧 run 时用 git diff 验证未触碰该 lane 触发路径
                • 写 manifest.json/README.md/tutorial.md/customer-view.json
                • 构建 verify-evidence-bundle/1（22 视口截图 + 58 检查点截图 + 16 录屏）
                                  │
                 artifact frontend-ci-evidence
                 artifact verify-evidence-bundle-frontend-ci-evidence
                                  │
                                  ▼  Tide 侧 ingest（每 5 分钟 / 手动）
              scripts/frontend-ci-evidence-ingest.mjs
                1) 发现未 ingest 的最新成功 frontend-evidence run
                2) 校验 manifest schema + run.head_sha + 蓝图 criteriaHash
                3) 原子刷新 docs/verification/frontend-ci/
                4) 合并 product-blueprints/frontend-solution.evidence.json
                5) 用 lib/github-evidence-import.js 导入 FACET_EVIDENCE_DIR
                   （生成 import-receipt.json，看板 /api/tide/evidence-bundles 可见）
                6) 只提交证据路径并 push（不碰其他脏文件）
```

三方消费同一份原始材料，不各自造数据：

- **verify**：`verification/verification.yaml` 绑定 A1/A2 → 单测 + 真实 CI artifact；sidecar 带 `criteriaHash`、`ciRunId`、`runUrl`、`artifact`。
- **看板**：`FACET_EVIDENCE_DIR/<bundleId>/bundle.json` 带 `import-receipt.json`，FACET `#/tide?view=evidence` 展示客户可见场景、截图与录屏。
- **客户教程**：`docs/verification/frontend-ci/tutorial.md` + `customer-view.json` 每次 ingest 自动刷新，直接作为客户教程/验收物料；同目录 `README.md` 是工程版证据摘要。

## 1. GitHub Actions：`frontend-evidence.yml`

触发：

- `workflow_run`：`mobile-gates` 或 `app-e2e` 在 main 分支完成后自动触发（`head_branch == 'main'` 才执行；PR run 只消耗几分钟判断后跳过/无新 run）。
- `workflow_dispatch`：手工补跑 / 首次验证。

不会循环：raw lanes 的 `on.push.paths` 只包含 `web/**`、`app/**`、`packages/core/**`、各自测试/脚本与 workflow 自身，不包含本 workflow 或 `docs/**`；ingest 回写 docs 的提交因此不会触发 raw lanes，也不会触发本 workflow。

每一步在 CI 内 fail-closed（任何一条不满足即整条 workflow 红，不产出 PASS 证据包）：

- 选中的 `mobile-gates` / `app-e2e` run 必须 `completed + success`，artifact 必须存在且未过期；
- 视口 artifact 必须有唯一 `ci-lane.json`（`mobile-viewport-ci-lane/1`）且浅/深两跑 `passed=11, failed=0`；两份 `viewport-audit-{light,dark}.json` 每页 `ok=true`、`pageState=ready`、`pageStateExempted=false`、`overflowPx=0`、`smallTargetCount=0`、截图存在；
- 控制台白名单 `entries`/`used` 必须为空；每页 `console.exempted` 只允许 `echo-of-blocked-external`（门主动阻断外链后的回显，不是白名单豁免）；
- 对账 `parity-report.json` 必须 `verdict=pass`、`unclassified=0`、`agedPlanned=0`、`candidates=0`，`classified == webPageRoutes`；
- Android/iOS 索引必须 `schema=mobile-e2e-evidence-index/1`、`platform` 匹配、`sourceCommit` 匹配 run head、`run.runId` 匹配、`checkpointCatalog.ok=true`、`recordingsOk=true`、8 个 flow 每个至少 1 张截图与 1 段录屏；逐个文件校验 bytes + sha256（覆盖 checkpoint、recording 与 `index.files` 全量清单）；
- 旧 lane 复用规则：若 `lane.headSha != sourceMainCommit`，对 `git diff --name-only <laneHead>..<sourceMainCommit>` 的每个变更文件与该 lane 的 `on.push.paths` 匹配；命中任意一条即 `LANE_STALE` 失败（必须在当前提交重跑该 lane）；全部不命中才允许复用并在 manifest `evidenceValidity` 记录真实 diff 路径列表。

产物：

| artifact | 内容 | 保留期 |
| --- | --- | --- |
| `frontend-ci-evidence` | `manifest.json`（`frontend-ci-evidence/1`）、`README.md`、`tutorial.md`、`customer-view.json`、`mobile-gates-<runId>/`（ci-lane/浅深视口 json+md/parity 报告/artifact 文件清单与 sha256）、`app-e2e-<runId>/{android,ios}/{index.json,store-listing.md}` | 30 天 |
| `verify-evidence-bundle-frontend-ci-evidence` | `verify-evidence-bundle/1`：18 个场景（视口浅/深 + 16 个模拟器 flow）、54 个客户可见附件（22 视口截图、32 检查点截图、16 录屏，sha256/bytes 固化）、`customer-view.html`、`summary.md` | 30 天 |

`manifest.verification` 绑定 `product-blueprints/frontend-solution.yaml#us-frontend-ci-evidence` 的 `A1`，带由蓝图实时计算出的 `criteriaHash`（与 `lib/tide-verification.js` 的 `scenarioHash` 一致，单测锁定）。

## 2. Tide 侧 ingest：`frontend-ci-evidence-ingest`

```bash
# 手动跑一轮（dry-run 只发现+校验，不写入）
node scripts/frontend-ci-evidence-ingest.mjs --workspace <tide-checkout> \
  --evidence-root "${FACET_EVIDENCE_DIR:-$HOME/.facet/evidence}" --dry-run --json

# 实际 ingest（默认自动 push 到 remote main；--no-push 只本地提交）
node scripts/frontend-ci-evidence-ingest.mjs --workspace <tide-checkout> \
  --evidence-root "${FACET_EVIDENCE_DIR:-$HOME/.facet/evidence}" --remote origin

# 指定某次 run 或强制重放
node scripts/frontend-ci-evidence-ingest.mjs --workspace <tide-checkout> --run-id <id> --force --no-push
```

幂等与写入范围：

- 已记录在 `verification/frontend-ci/index.json`（schema `frontend-ci-evidence-index/1`）的 `runId` 不再重复处理；无新成功 run 时退出 0 且不碰 git。
- `docs/verification/frontend-ci/` 整体替换为本次 artifact 的生成内容（原子 rename）。
- `verification/frontend-ci/index.json` 记录每次 run 的 `sourceMainCommit`、`generatedAt`、`ingestedAt`、`bundleId`、`mobileGatesRunId`、`appE2eRunId`、`criteriaHash`。
- `product-blueprints/frontend-solution.evidence.json` 仅替换 `source=frontend-ci` 且同 story/scenario 的旧条目，保留其他来源（如 `tide-verification`）。
- 证据根导入走规范 `importGithubEvidence`（`lib/github-evidence-import.js`）：校验 run success、bundle 完整性、`bundle.ciRunId === run.id`、`bundle.commit` 属于 run tested commits；写入 `import-receipt.json`。看板 `GET /api/tide/evidence-bundles` 应能列出 `frontend-ci-evidence-<workflowRunId>`。列表/详情对成功校验的 bundle 按 manifest + 目录内文件元数据指纹缓存，看板轮询不会重复重哈希数百 MB 截图/录屏；任意文件新增、删除或修改都会使指纹变化并重新走完整校验（篡改仍 409/跳过）。
- git 提交仅 `git add -- docs/verification/frontend-ci verification/frontend-ci/index.json product-blueprints/frontend-solution.evidence.json`，不吞并工作区其他修改；每轮开始、写入任何生成物之前先 `git fetch <remote> main && git merge --ff-only FETCH_HEAD` 快进到最新主干，push 使用 `HEAD:refs/heads/main`，若被并发提交抢先则 `fetch + rebase FETCH_HEAD` 有界重试；若上一轮已 commit 但 push 失败，下一轮会 rebase 到最新主干并补推该待推送提交，不会因 index 已含 runId 而永久跳过。所有 git 子进程有 600s 超时，避免远端挂起卡死 LaunchAgent。仓库配置的 `pre-push` hook 会在**建立远端连接之前**先由脚本按 git 相同的 ref 行协议执行（hook 失败仍阻断 push，不重试），通过后再 `git push --no-verify`；这样慢 hook（如全仓 committed-tree 扫描数分钟）不会让已打开的 SSH 连接因空闲被远端断开，也保留完整的 hook 门禁。

### macOS 常驻（LaunchAgent）

```bash
scripts/install-frontend-ci-evidence-ingest-launchd.sh \
  --workspace <tide-checkout> \
  --evidence-root "${FACET_EVIDENCE_DIR:-$HOME/.facet/evidence}" \
  --remote origin --interval 300
# 查看/卸载
scripts/install-frontend-ci-evidence-ingest-launchd.sh --print ...
scripts/install-frontend-ci-evidence-ingest-launchd.sh --uninstall
```

- label：`cloud.finddata.frontend-ci-evidence-ingest`
- plist：`~/Library/LaunchAgents/cloud.finddata.frontend-ci-evidence-ingest.plist`
- 日志：`~/.facet/logs/frontend-ci-evidence-ingest.log`
- 依赖：`gh` 已登录（或 `GITHUB_TOKEN`/`GH_TOKEN` 环境变量有 actions:read / contents:read 权限）、workspace 为可 push 的 Tide 检出（根依赖已安装以提供 `jszip`）。
- 注意：ingest 回写的是私有/权威主干（gitee `main`）；公开镜像由 `scripts/make-public-snapshot.mjs` 从该主干生成，不要直接在公开仓 main 上追加 ingest 提交（下次切快照会被覆盖）。

## 3. 失败码与处理

| code | 含义 | 处理 |
| --- | --- | --- |
| `LANE_STALE` | 复用的 lane run 之后有改动命中该 lane 的 `on.push.paths` | 等/触发该 lane 在当前提交重跑，再重跑 `frontend-evidence` |
| `ARTIFACT_EXPIRED` / `ARTIFACT_MISSING` | artifact 过期或缺失 | 重新触发 raw lane 后重跑聚合 |
| `VIEWPORT_GATE_FAILED` / `PARITY_GATE_FAILED` / `MOBILE_EVIDENCE_FAILED` | 原始证据不是全绿 / 文件校验失败 | 修真实问题，不豁免；聚合器不会把红证据包装成 PASS |
| `CRITERIA_HASH_STALE` | 蓝图 A1 验收文本变了，artifact 仍是旧 hash | 重跑 `frontend-evidence` 生成新 manifest |
| `MANIFEST_COMMIT_MISMATCH` | manifest sourceMainCommit 与 frontend-evidence run head 不一致 | 检查 workflow 是否 checkout 了 `github.sha` 且未在别处切换 HEAD |
| `TOKEN_MISSING` | 本地无 gh 登录/token，无法导入看板证据 | `gh auth login` 或设置 `GITHUB_TOKEN` |

## 4. 验证绑定

| binding id | story.scenario | tests | 说明 |
| --- | --- | --- | --- |
| `ci-frontend-evidence-index-test` | `us-frontend-ci-evidence.A1` | `test/mobile-evidence-index.test.mjs`, `test/frontend-ci-evidence.test.mjs` | 夹具伪造 GitHub run/artifact/gh，验证聚合、教程生成、bundle 构建、ingest 幂等与 sidecar/index |
| `ci-frontend-evidence-aggregator-fail-closed-a2` | `us-frontend-ci-evidence.A2` | `test/frontend-ci-evidence.test.mjs` | 红门/篡改/白名单豁免/非回显豁免/缺截图/过期 hash/触发路径变更一律拒绝；40px 控件与深色白底本身的红判在 mobile-gates 视口门 |

历史 `docs/verification/frontend-ci` 曾由一次性脚本生成；本机制落地后的第一次 ingest 会以 CI artifact 为准整体替换它。
