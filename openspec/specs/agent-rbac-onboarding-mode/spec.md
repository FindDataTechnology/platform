# agent-rbac-onboarding-mode Specification

## Purpose

锁定 agent-rbac 故事 `us-rbac-onboarding-mode`（智能体团队按 rbac-onboarding 模式 / Tide 七岗接入与切档）的验收口径：tide-guide pack 的 `rbac-onboarding` 技能声明一致；`docs/rbac-service-onboarding.md` 与技能提供可复用的接入链、Tide 七岗职责、领域 DoD 与 CLI 只读边界；首批 erp / research / acp-chat 清单合法且全领域清单体检 0 errors。作为该故事的声明与执行证据口径。

## Requirements

### Requirement: tide-guide pack 声明 rbac-onboarding 技能且 SKILL.md 与 manifest 一致

`packs/tide-guide/manifest.json` SHALL 在 `skills` 中声明 `rbac-onboarding` 技能，且 `packs/tide-guide/skills/rbac-onboarding/SKILL.md` MUST 存在并与 manifest 声明一致：frontmatter `name` 等于技能名、`description` 与 manifest 中的 description 一致、`metadata.version` 等于 `manifest.version`、声明 `license`，且 `packs/tide-guide/README.md` 列出该技能；`packs/tide-guide/test-skills.test.mjs` MUST 全绿。

#### Scenario: A1 技能清单与 manifest 声明一致
- **WHEN** 运行 `node --test packs/tide-guide/test-skills.test.mjs`
- **THEN** 全部用例通过并退出 0（当前 72 pass / 0 fail）：manifest 含 rbac-onboarding 技能声明，SKILL.md 存在、frontmatter 必填字段齐全、version 与 manifest 一致、description 与 manifest 一致，且 `tide-role, tide-explore and rbac-onboarding are present` 用例确认 rbac-onboarding 在 `manifest.skills` 中

### Requirement: 接入文档与技能给出可复用作业口径、七岗职责、领域 DoD 与 CLI 只读边界

`docs/rbac-service-onboarding.md` 与 `packs/tide-guide/skills/rbac-onboarding/SKILL.md` SHALL 写清 `scaffold → check → plan → 入口（createManifestBusinessGate / rbac-proxy）→ shadow → enforce` 接入链、Tide 七岗（planner / implementer / reviewer / verifier / steward / proposer / dispatcher）职责与 `### 5.3 领域接入完成定义（DoD）`；`scripts/rbac-onboarding.mjs` 的 `list / check / plan / domains` MUST 只读（不发起网络请求、不改服务清单、不写策略库），唯一写盘 MUST 是 `scaffold` 新建单份默认 `mode: "shadow"` 的清单骨架且不覆盖已有文件；任何命令 MUST NOT 自动把清单 `mode` 切 `enforce`。

#### Scenario: A2 文档+技能约定与 CLI 只读边界可复核
- **WHEN** 运行 `node --test test/rbac-onboarding-workflow.test.mjs && node --test test/rbac-onboarding.test.mjs`
- **THEN** 全部用例通过并退出 0（workflow 4 pass / onboarding 10 pass）：A2 用例断言文档与 SKILL.md 均含接入链关键字、七岗表齐全、§5.3 DoD 与「不自动写策略库 / 不自动切 enforce」边界；CLI 只读边界用例断言源码无 fetch / HTTP 客户端、仅 1 处 `writeFileSync`（scaffold）且默认 `mode: "shadow"`，并在临时目录实跑 scaffold → list → check → plan，清单文件在 list/check/plan 前后字节一致，plan 声明「当前只是骨架，未自动落库」并保留 mode=shadow 观察步骤；`rbac-onboarding.test.mjs` 的 plan 用例验证策略模板可直接 POST `/api/rbac/policies` 且 rollout 含 shadow→enforce 步骤

### Requirement: 首批三份清单合法且以 shadow 起步（含历史基线口径）

`rbac/services/erp.json` / `research.json` / `acp-chat.json` SHALL 通过 `validateServiceManifest` 且 `mode === rollout.stage`；`rbac-onboarding list` MUST 列出三者且 `errors` 为空，`rbac-onboarding check --service <name>` MUST 以 0 errors 通过。首批三份清单在 2026-12-25 `scaffold` 时均以 `shadow` 起步（scaffold 默认档见 A2），当前档位由后续各领域 enforce 试点 story 推进；ERP 154 动作、research 9 动作 `scan=off`、acp-chat `scan.repo=self` 且读写动作不低于基线 24 写 + 16 读（当前 45 动作 = 28 写 + 17 读）。

#### Scenario: A3a 首批清单合法且单服务 check 0 errors
- **WHEN** 运行 `node scripts/rbac-onboarding.mjs list` 与 `node scripts/rbac-onboarding.mjs check --service erp|research|acp-chat`
- **THEN** list 列出 erp / research / acp-chat 且 `errors=[]`；单服务 check 均输出 `RBAC_ONBOARDING_CHECK OK services=1 ... errors=0`（`erp actions=154 roles=7`、`research actions=9 roles=5`、`acp-chat actions=45 roles=4 scan=45/45 routes`）

### Requirement: 全领域清单体检 0 errors（含历史基线口径）

`node scripts/rbac-onboarding.mjs check` SHALL 以 0 errors 通过（当前 22 份服务清单 / 2266 个动作全部 enforce），告警 MUST 仅限本机未检出扫描仓与内部系统未配 scan 两类环境性告警，MUST NOT 出现 `uncoveredWrites` / `staleActions` / 未声明类告警；有 `fd-erp-vertical-api` 兄弟仓时 ERP 供应链扫描 MUST 覆盖 154/154，research `scan=off`，acp-chat 扫描 MUST `covered=routes`（当前 45/45）。蓝图成文基线（20 份清单 / 1016 动作 / 0 告警）为 2026-12-25 快照，回归测试对服务数与动作数取下界并锁定当前事实。

#### Scenario: A3b 全领域 check 0 errors 且扫描覆盖可核对
- **WHEN** 运行 `node --test test/rbac-onboarding-workflow.test.mjs`
- **THEN** A3 用例输出 pass：check `ok=true`、`errors=[]`、`services>=20`、`totalActions>=1016`、所有行 `ok=true`、无 uncovered/stale/未声明类告警；acp-chat 扫描 covered=routes=45 且 uncoveredWrites/staleActions 为空、research `scan=null`；有 sibling 仓时 erp 扫描 154/154（本机 finddata 布局全量 check 实测 `services=22 actions=2266 errors=0 warnings=2`）

### Requirement: 自包含回归测试作为场景判据并与蓝图双侧登记

`test/rbac-onboarding-workflow.test.mjs` SHALL 以 `node --test` 自包含执行 A1/A2/A3 场景断言（不依赖外部数据库/服务；ERP 154/154 真仓扫描在本机存在 `fd-erp-vertical-api` 兄弟仓时执行、缺仓时按环境跳过）；change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 A1/A2/A3 且与 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-onboarding-mode.links.changes` 双侧登记（`status: ready` 不由本 change 手改）。

#### Scenario: 声明校验与蓝图 strict 通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs agent-rbac-onboarding-mode-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml`
- **THEN** 分别输出 `agent-rbac-onboarding-mode-evidence: 3 scenario declaration(s) valid` 与 `product-blueprints/agent-rbac.yaml: OK — 39 story(ies), version 66` + `✔ strict 通过`，均退出 0