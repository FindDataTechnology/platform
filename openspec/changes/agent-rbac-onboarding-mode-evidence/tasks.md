# Tasks: agent-rbac-onboarding-mode-evidence

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-onboarding-mode` 登记 `links.changes: [agent-rbac-onboarding-mode-evidence]`（status 保持 ready），蓝图 version 65 → 66 并追加 history v66
- [x] 1.2 新增 `openspec/changes/agent-rbac-onboarding-mode-evidence/acceptance.yaml`，以 `command-succeeds` 覆盖 A1（`node --test packs/tide-guide/test-skills.test.mjs`）、A2（`node --test test/rbac-onboarding-workflow.test.mjs && node --test test/rbac-onboarding.test.mjs`）、A3（workflow 测试 + `rbac-onboarding list` + erp/research/acp-chat 单服务 check）
- [x] 1.3 新增 `specs/agent-rbac-onboarding-mode/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-onboarding-mode/spec.md`
- [x] 1.4 修正 `docs/rbac-service-onboarding.md` §6 快照漂移（22 份清单 2177→2266 动作、facet-host 904→992 动作 = 481 写 + 511 读、本机 finddata 布局 check errors=0 warnings=2），§5.1 补故事证据载体指针，§7 复跑命令补 workflow 与 test-skills 测试
- [x] 1.5 复核既有 `packs/tide-guide/test-skills.test.mjs`、`test/rbac-onboarding-workflow.test.mjs`、`test/rbac-onboarding.test.mjs`、`scripts/rbac-onboarding.mjs` 与首批三份清单在收口基线上未漂移
- [x] 1.6 补全 `docs/tide/sprints/sprint-1798513213040/pkt-035-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node --test packs/tide-guide/test-skills.test.mjs` → `tests 72 / pass 72 / fail 0 / skipped 0`（exit 0）
- [x] 2.2 `node --test test/rbac-onboarding-workflow.test.mjs` → `tests 4 / pass 4 / fail 0 / skipped 0`（exit 0）
- [x] 2.3 `node --test test/rbac-onboarding.test.mjs` → `tests 10 / pass 10 / fail 0 / skipped 0`（exit 0）
- [x] 2.4 `node scripts/rbac-onboarding.mjs list` → exit 0，22 份清单（erp actions=154、research actions=9、acp-chat actions=45、facet-host actions=992）
- [x] 2.5 `node scripts/rbac-onboarding.mjs check --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=22 actions=2266 errors=0 warnings=2`（19 个可扫描服务全部 covered=routes；2 条告警为 facet-host 未配 scan 与 zhiyantai-internal 本机未检出，均为环境性）；单服务 check：erp `actions=154 roles=7 scan=154/154`、research `actions=9 roles=5 scan=off`、acp-chat `actions=45 roles=4 scan=45/45`
- [x] 2.6 `node scripts/rbac-onboarding.mjs domains --json` → `ok=true domains=30 services=22 byStatus={"http-api":18,"mcp-surface":4,"platform-host":6,"no-api":2} errors=[]`
- [x] 2.7 通过 `node scripts/check-story-acceptance-decl.mjs agent-rbac-onboarding-mode-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`、`openspec validate agent-rbac-onboarding-mode-evidence --strict`、`openspec validate agent-rbac-onboarding-mode --type spec --strict` 与 `git diff --check`

## 3. 诚实边界

- [x] 3.1 既有实现（`scripts/rbac-onboarding.mjs`、`packs/tide-guide/skills/rbac-onboarding/SKILL.md`、`rbac/services/*.json`）未改动，本包只补证据载体与文档快照纠偏
- [x] 3.2 不改 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-onboarding-mode` 正文/acceptance/`status`（保持 `ready`，verified 由 Tide gate/verdict 按场景证据判定），不伪造未运行的回执
- [x] 3.3 全领域 check 的 2 条 warning 是环境性的（本机未检出 `zhiyantai-internal` 扫描仓、`facet-host` 内部系统由 `rbac-host-wire-gen --check` 守护而未配 scan）；有 sibling `fd-erp-vertical-api` 仓时 ERP 扫描 154/154 已实测，缺仓环境按测试约定跳过扫描断言