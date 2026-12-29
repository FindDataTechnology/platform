---
lane: fix
stories:
  - us-rbac-onboarding-mode
---

# Change: agent-rbac-onboarding-mode-evidence

## Why

`us-rbac-onboarding-mode`（智能体团队按 rbac-onboarding 模式 / Tide 七岗接入与切档）的技能、文档、CLI 与回归判据已经落地在当前基线：

- `packs/tide-guide/manifest.json` 声明 `rbac-onboarding` 技能，`packs/tide-guide/skills/rbac-onboarding/SKILL.md`（version `1.54.0`、description 与 manifest 一致）与 `packs/tide-guide/README.md` 列出该技能；`packs/tide-guide/test-skills.test.mjs` 72/72 全绿；
- `docs/rbac-service-onboarding.md` 与 SKILL.md 写清 `scaffold → check → plan → 入口（createManifestBusinessGate / rbac-proxy）→ shadow → enforce` 接入链、§5.2 Tide 七岗（planner/implementer/reviewer/verifier/steward/proposer/dispatcher）、§5.3 领域接入 DoD 与 CLI 只读边界（`list/check/plan/domains` 不改清单不写库、`scaffold` 默认 `mode: "shadow"`、任何命令不自动切 `enforce`）；
- `scripts/rbac-onboarding.mjs` 只读 CLI 与首批 erp / research / acp-chat 清单、全领域 22 份清单 / 2266 动作体检（`check errors=0`）可复跑；
- `test/rbac-onboarding.test.mjs`（10 条）与 `test/rbac-onboarding-workflow.test.mjs`（A1/A2/A3 共 4 条）锁定上述契约。

但蓝图故事 `us-rbac-onboarding-mode` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描（no-carrier 判定）仍把它列为 story gap；同时 `docs/rbac-service-onboarding.md` §6 快照仍停留在 2026-12-28 的「22 份清单、2177 动作 / facet-host 904 动作」，与当前实测（22 份、2266 动作 / facet-host 992 动作 = 481 写 + 511 读）漂移。

本 change 只补故事证据载体与文档快照纠偏：不改已经生效的 RBAC 运行时与 CLI 行为，不改故事正文/验收/`status: ready`，不把故事手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-onboarding-mode` — 作为 r-owner，我希望有一条可复用的作业口径，让智能体团队/Tide 岗位按清单接入新服务、维护存量、外部接入和 shadow→enforce 切档，以便 ERP/投研/Coding 等领域复制同一套接入流程，规则不靠个人记忆。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-onboarding-mode` 故事上登记 `links.changes: [agent-rbac-onboarding-mode-evidence]`（`status: ready` 保持不变），蓝图 `version: 65 → 66` 并追加 `history` v66。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把三条场景绑定到可复跑判据：
  - A1 → `node --test packs/tide-guide/test-skills.test.mjs`；
  - A2 → `node --test test/rbac-onboarding-workflow.test.mjs && node --test test/rbac-onboarding.test.mjs`；
  - A3 → `node --test test/rbac-onboarding-workflow.test.mjs && node scripts/rbac-onboarding.mjs list && node scripts/rbac-onboarding.mjs check --service erp && node scripts/rbac-onboarding.mjs check --service research && node scripts/rbac-onboarding.mjs check --service acp-chat`。
- 新增 `specs/agent-rbac-onboarding-mode/spec.md` 规格增量并同步主规格 `openspec/specs/agent-rbac-onboarding-mode/spec.md`，锁住 A1/A2/A3 判据与历史基线口径。
- 修正 `docs/rbac-service-onboarding.md` §6 快照漂移：22 份服务清单 / 2266 个动作（全部 enforce）、facet-host 992（481 写 + 511 读）、本机 finddata 布局 `check services=22 actions=2266 errors=0 warnings=2`；§5.1 补故事证据载体指针；§7 复跑命令补 `test/rbac-onboarding-workflow.test.mjs` 与 `packs/tide-guide/test-skills.test.mjs`。
- 补全 `docs/tide/sprints/sprint-1798513213040/pkt-035-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。

## 判据口径

- A1：`node --test packs/tide-guide/test-skills.test.mjs` → `tests 72 / pass 72 / fail 0`；rbac-onboarding 的 SKILL.md frontmatter name/description/version/license 与 manifest 一致并在 `manifest.skills` 内。
- A2：`node --test test/rbac-onboarding-workflow.test.mjs` → 4/4；`node --test test/rbac-onboarding.test.mjs` → 10/10；文档+技能写清接入链/七岗/DoD/CLI 边界；CLI 源码只读（无 fetch、唯一 `writeFileSync` 是 scaffold 默认 shadow），临时目录实跑 scaffold→list→check→plan 清单字节不变。
- A3：`node scripts/rbac-onboarding.mjs list` exit 0 列出 22 份；`check --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=22 actions=2266 errors=0 warnings=2`（2 条均为环境性：facet-host 内部系统未配 scan、本机缺 `zhiyantai-internal` 扫描仓；19 个可扫描服务全部 covered=routes，无 uncoveredWrites/staleActions）；单服务 check：erp `actions=154 roles=7 scan=154/154`、research `actions=9 roles=5 scan=off`、acp-chat `actions=45 roles=4 scan=45/45`。
- 基线口径说明：蓝图 A3 的「20 份清单、1016 动作、0 告警、全部 shadow 起步、acp-chat 40（24 写 + 16 读）」是 2026-12-25 成文快照；当前 22 份清单由 scaffold 默认 shadow 起步后经各领域 enforce 试点 story 推进，acp-chat 增至 45（28 写 + 17 读），回归测试对数量取下界并锁定当前事实，不篡改蓝图正文。

## Non-goals

- 不改 `scripts/rbac-onboarding.mjs`、`docs/rbac-service-onboarding.md` 的链路规则正文、`packs/tide-guide/skills/rbac-onboarding/SKILL.md` 与 `rbac/services/*.json` 的运行时/语义行为；
- 不改 `product-blueprints/agent-rbac.yaml` 的故事正文、验收条文与 `status`（保持 `ready`）；
- 不触碰历史归档（`openspec/changes/archive/`）与 Tide 台账。

## Impact

- 规格/文档：`openspec/changes/agent-rbac-onboarding-mode-evidence/*`、`openspec/specs/agent-rbac-onboarding-mode/spec.md`、`product-blueprints/agent-rbac.yaml`（links + version 66 + history v66）、`docs/rbac-service-onboarding.md`（§5.1/§6/§7）、`docs/tide/sprints/sprint-1798513213040/pkt-035-change-summary/instance.json`。
- 运行时代码：无（实现已在基线，本包只补证据载体、纠偏快照并复跑验证）。