# Tasks: yizuo-role-assembled-workspace-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 核验既有实现（基线 `66aa4e32f1d191f5a7c95e0820b17c7277d39094` 已有）：`server/onboarding.js` 的 `buildPlan`（套装清单 / `defaultExpert` / `layoutPreset` / `landing`）与 `roleWorkspaceReadiness`（`role_config_missing` 各 reason），`server/routes/onboarding.js` 的 `POST /api/onboarding/role-workspace`（就绪时装套装 + 切专家 + 落首屏，缺失时 422 且零副作用），`test/role-workspace.test.mjs` 的 7 条真实路径测试，`scripts/test-yizuo-stories.mjs` 的 `us-yz-role-assembled-workspace.A1/.A2` 场景探针
- [x] 1.2 复跑 `node --test test/role-workspace.test.mjs`（7/7 通过）与 A1/A2 探针（均 `pass`），确认验收场景真实成立
- [x] 1.3 新增 `acceptance.yaml`（A1/A2 两条 `command-succeeds` 场景声明）与 `specs/yizuo-role-assembled-workspace-evidence/spec.md` 规格增量
- [x] 1.4 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.5 在 `product-blueprints/yizuo.yaml` 为 `us-yz-role-assembled-workspace` 登记 `links.changes: [yizuo-role-assembled-workspace-evidence]`，version 9→10、updated 置 2026-12-29 并追加 history v10（故事正文、acceptance 与 status 保持 ready，不手改 verified）
- [x] 1.6 收尾归档（sprint-20261229-061321 pkt-037）：执行 `openspec archive yizuo-role-assembled-workspace-evidence --yes`，change 目录 6 个文件原样移入 `openspec/changes/archive/2026-12-29-yizuo-role-assembled-workspace-evidence/`（活跃区不再残留该 change），delta spec 合并新建主规格 `openspec/specs/yizuo-role-assembled-workspace-evidence/spec.md`（+ 1 added）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-role-assembled-workspace --scenario A1` 与 `--scenario A2`，两条均 `pass`（归档前后各复跑一次：A1 `pass us-yz-role-assembled-workspace.A1`（A1 用例通过 3 条）、A2 `pass us-yz-role-assembled-workspace.A2`（A2 用例通过 3 条），exit 0）
- [x] 2.2 运行 `node --test test/role-workspace.test.mjs`，7/7 通过（归档前后各复跑一次：`tests 7 / pass 7 / fail 0 / cancelled 0 / skipped 0`，exit 0；worktree 初始无 `node_modules`，按同批 worktree 约定软链 `/Users/chengsishi/finddata/paas/node_modules` 后真实执行 express loopback 路由测试）
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-role-assembled-workspace-evidence`（归档前 `2 scenario declaration(s) valid`，exit 0；归档后活跃区无该 change，输出 `no acceptance.yaml scenarios (ok)`，exit 0，归档 `acceptance.yaml` 随目录保留）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`（`OK — 14 story(ies), version 13` + `✔ strict 通过`，exit 0）、`node scripts/check-product-blueprint.mjs changes --strict`（11 处违反均为基线既有欠账，0 处涉及本 change）、`openspec validate yizuo-role-assembled-workspace-evidence --strict`（归档前 Change valid；归档后主规格 `Specification 'yizuo-role-assembled-workspace-evidence' is valid`，exit 0）、`git diff --check`（exit 0）
- [x] 2.4 `openspec validate --archived --strict --json` 筛选本归档条目：`{"id":"2026-12-29-yizuo-role-assembled-workspace-evidence","type":"change","valid":true,"issues":[],"durationMs":4}`（全量命令整体 exit 1 系历史归档既有欠账，与本包无关）
- [x] 2.5 `node scripts/tide-blueprint.mjs list --json --product yizuo` 核对 `us-yz-role-assembled-workspace`：changes[0].changeId=`yizuo-role-assembled-workspace-evidence`、scenarioCoverage `{total:2, declared:2, missing:[]}`、declaredStatus=ready、verdict=ready、missingEvidence=[A1,A2]（证据待 Tide gate 结算，属正常流程）；exit 0
- [x] 2.6 `node --test scripts/test-openspec-archive-hygiene.mjs`：本 change 已不在 complete-but-open offender 列表（offenders 为 22 个并行活跃 change，超出本包 scope 未改动）

## Workflow follow-up

- 已用 `openspec archive yizuo-role-assembled-workspace-evidence --yes` 归档到
  `openspec/changes/archive/2026-12-29-yizuo-role-assembled-workspace-evidence/`，并把
  `specs/yizuo-role-assembled-workspace-evidence/spec.md` 合并进
  `openspec/specs/yizuo-role-assembled-workspace-evidence/spec.md`；`acceptance.yaml` 随归档目录
  保留供 tide-blueprint 继续统计 scenarioCoverage（declared=2、missing=[]）。
- 故事 `us-yz-role-assembled-workspace` 的 `status` 保持 ready，由 Tide gate/证据链判定 verified，
  不手改蓝图 status。