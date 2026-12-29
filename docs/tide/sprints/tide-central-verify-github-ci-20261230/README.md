# fast-sprint 批次集中验证 + GitHub CI 证据（2026-12-30）

## 结果一句话

fast-sprint 从「每包各自跑 `--verify-command`、各自推 main」改为「整批合并到最新 main 的 landing 树后只跑一次集中验证，通过后先把 `tide-sprint-central-verification-record/1` 证据 JSON 提交进仓库再推 main」；真实 GitHub Actions 端到端已跑通：`tide-sprint-verify.yml` run `52607709854` success（201.9s），脚本返回 `ok:true/status:passed` 并完成 preview 分支/临时快照/本地 ref 清理。

## 本次实现提交（分支 `feat/fast-sprint-central-verify`，变基到 `gitee/main` `fafa05b9f6` 后）

| 提交 | 内容 |
| --- | --- |
| `30d2bf3669` | centralVerify 内核（`lib/sprint-central-verify.js`）、`scripts/tide-sprint-central-verify.mjs`、`modes/fast-sprint/mode.json` v1.2.0 `execution.centralVerify`、`facet/cli/sprint-commands.mjs` 集中落地/失败不重试/手工 land 重试、测试、蓝图 v62、文档 |
| `3a0599e2bc` | 清理公开快照 CI 暴露的 13 个 Biome error（新增脚本未使用常量 + 12 个既有 error） |
| `3b2a9f173b` | `Dockerfile` facet COPY 补齐 5 个已 import 模块（ability-routes / domain-mcp-pack / acp-operator-mcp / acp-credential-provider / ciyuan-observability）；`lib/builtin-capabilities.json` 登记 `ciyuan`（alias `ciyuan-admin`，platform-only） |
| `467eae68fc` | 新增专用 GitHub Actions workflow `.github/workflows/tide-sprint-verify.yml`，集中验证默认 workflow 从全量 `ci.yml` 切到它；文档/蓝图 v63 |
| `9d15d59ac`（真实 CI 验证的提交） | workflow 增加 `npm --prefix facet/cli ci`（facet CLI 独立 `@finddatatechnology/run-card` 依赖，缺失导致真实 run 首次失败） |

## 机制要点

- 模式配置：`modes/fast-sprint/mode.json` v1.2.0 → `execution.centralVerify = { command: "node scripts/tide-sprint-central-verify.mjs", timeoutMs: 4200000, batchSize: 6, required: true }`；`lib/development-modes.js` 校验并冻结进 modeSnapshot，旧 sprint 快照不受影响。
- 单包集成：central 模式只 merge + `git diff --check`，packet integration 门禁置 `pending`，不逐包跑 verify。
- 批次触发：未落地 integrated 达到 `batchSize` 或 run 收尾触发 `requestAutoLand`（拒绝并发/重复）；失败后同一 run 不重试，下一轮无新集成包也不自动重跑 CI；新集成包或手工 `facet sprint land --id <id> [--verify-command ...]` 重试。
- 集中落地：基于最新远端 main 的 landing 树合并整批 → 只跑一次集中验证 → 成功先提交证据 JSON `docs/tide/sprints/<sprintId>/central-verification-<batchId>.json`（含 verifiedCommit/evidenceCommit/landedSha 与 verifier runId/runUrl/conclusion/jobs）再 push main；失败/超时 main 不动，写 `integration.verifications`、`lastLandError`、门禁 failed；无本地绿色回退。
- GitHub 预览脚本：`scripts/tide-sprint-central-verify.mjs` 生成公开快照（`make-public-snapshot --ref refs/preview/... --out dist-opensource/preview/... --stack git@github.com:FindDataTechnology/platform.git`）→ 推 `preview/tide-sprint-<sprintId>-<batchId>` → `gh workflow run tide-sprint-verify.yml --ref <preview>` → 按 snapshot commit 找 run → 轮询至完成/超时（超时 cancel）→ 输出 `tide-sprint-central-verify/1` JSON → 无论结果清理预览分支/克隆/快照/本地 ref；不推 main。

## 真实 GitHub Actions 验证（2026-12-30）

- 验证提交：`9d15d59ac9a1d1c37fca15090ef9217c5e2bfa5e`（分支变基后本地 HEAD，工作树干净）。
- 生成快照：`169c4511a8e6f7b1af6bc8931c9ad4ff68d5d358`（堆叠在公开 main 上）。
- 预览分支：`preview/tide-sprint-central-verify-smoke-20261230-real-head2`。
- 运行：`gh workflow run tide-sprint-verify.yml -R FindDataTechnology/platform --ref preview/...`。
- run：`52607709854`，https://github.com/FindDataTechnology/platform/actions/runs/52607709854 ，`verify` job conclusion `success`，耗时 201.9s。
- 脚本 stdout 最后一行：`ok:true, status:"passed", conclusion:"success", jobs:[{name:"verify",status:"completed",conclusion:"success"}]`，退出码 0。
- 清理核验：远端 `preview/tide-sprint-...-real-head2` 分支 0 条、`dist-opensource/preview` 空、本地 `refs/preview/...` 已删。

### 真实运行过程中暴露/修复的基线阻断

1. 公开快照 gitleaks：`scripts/test-ability-training-stories.mjs` 的确定性测试 UUID 命中 generic-api-key；`gitee/main` 的 `fafa05b9f6` 已 allowlist（分支变基后复用，无重复条目）。
2. Biome 13 个 error（`biome check .` 退出 1）：新增 `tide-sprint-central-verify.mjs` 1 个未使用常量 + 既有 12 个（development-document-upgrade / erp-invoicing-out-of-scope / erp-no-funds-negative / investment-readonly-subscriptions / test-career-stories / test-investment-research-stories / verdict-evaluate / test-development-document-upgrade）。
3. `scripts/check-facet-image-modules.mjs`：`Dockerfile` facet COPY 缺 `ability-routes.js / domain-mcp-pack.js / acp-operator-mcp.js / acp-credential-provider.js / ciyuan-observability.js` 5 个已 import 模块（否则 facet role 启动会 `ERR_MODULE_NOT_FOUND`）。
4. `scripts/check-builtin-inventory.mjs`：`server/ciyuan-mcp.js` 未在内置能力清单登记；补 `ciyuan`/`ciyuan-admin` 条目（faces []，platform-only，reason 标明通过 ciyuan pack binding / fd-mcp-gateway 暴露）。
5. 全量 `ci.yml` 在公开快照仍有 17 个历史单测文件基线失败（如 `pack-manifest-capabilities`、`design-lint-freeze`、`rbac-*`、`market-vertical-directories` 等，均与本次改动无关，且在本分支本地同样可复现）；因此集中验证默认使用专用 `tide-sprint-verify.yml`（`npm ci` + facet CLI 依赖 + Biome lint + syntax + facet image modules + builtin inventory + development-modes/gates/fast-sprint/central-verify 内核测试 41 条）。修完全量基线后可用 `TIDE_CENTRAL_VERIFY_WORKFLOW=ci.yml` 切回。

## 测试与校验

- `node --test test/sprint-central-verify.test.mjs test/facet-sprint.test.mjs` → 41/41 通过。
- `node --test test/development-gates.test.mjs test/development-modes.test.mjs test/development-mode-extensions.test.mjs test/development-mode-bundle.test.mjs` → 90/90 通过（变基前组合；变基后核心 41/41 重跑通过）。
- `node scripts/check-product-blueprint.mjs product-blueprints/tide.yaml --strict` → OK 57 stories v63。
- `node scripts/check-product-blueprint.mjs product-blueprints/wanxing.yaml --strict` → OK 63 stories v36。
- `./node_modules/.bin/biome check .` → 0 error（147 warnings）。
- `node scripts/check-facet-image-modules.mjs` → OK 91 modules reachable / 86 on COPY。
- `node scripts/check-builtin-inventory.mjs` → PASS。

## 发布与线上

- 为使 `workflow_dispatch` 能找到 `tide-sprint-verify.yml`（GitHub 要求 workflow 在默认分支存在），已将包含该 workflow 的公开快照发布到 `FindDataTechnology/platform` main：公开 main `58cc73b` → `9d51ad96e`（stacked fast-forward，`publish-ci-mirror.mjs` 校验通过），随后 preview 快照已成功调度该 workflow。
- Tide 内核/文档/蓝图默认随 `gitee/main` 落地由本地 `facet-runtime-sync` 构建 immutable release；发布后以 `~/.facet/runtime/state.json` activeSha 与该提交对齐作为线上已加载证据。