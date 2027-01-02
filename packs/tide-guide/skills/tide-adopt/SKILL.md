---
name: tide-adopt
description: 把存量/传统项目改造成 Tide 项目：先 audit 只读盘点和定级（L0–L4），再 plan 出迁移计划、bootstrap 补验证清单骨架，随后按蓝图→测试绑定→CI/视觉证据→可验证性门禁→证据迭代逐批回补；也覆盖按当前领域范式（domain-pattern/ability-composition）迁移并重生实现。当用户说接入 Tide、Tide 化、改造存量项目、迁移传统项目、回补测试证据、领域范式升级/迁移时使用。
allowed-tools: Bash(node:*), Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.70.0"
---

# 存量项目 Tide 化（tide-adopt）

> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。
> 本技能不是把旧项目推倒重写，而是给它装上 Tide 的运行骨架：蓝图故事、测试绑定、CI 证据、视觉证据、可验证性门禁、交付节奏。迁移是增量、可反复执行的。

## 一条命令（先只读审计）

```bash
node scripts/tide-adopt.mjs audit --workspace . --out docs/tide-adoption-report.md --json-out docs/tide-adoption-report.json
```

输出 `tide-adoption-audit/1`：等级 `L0-traditional`→`L1-blueprinted`→`L2-bound`→`L3-evidenced`→`L4-tide-native`、每面 PASS/GAP/N/A、盘点与按 P0–P3 排好的缺口。**没有 Blueprint/清单的传统仓库也应正常出报告，不崩不猜。**

## 六步迁移法

| 步 | 做什么 | 命令 / 产物 |
| --- | --- | --- |
| 0 | 只读审计定级 | `node scripts/tide-adopt.mjs audit --workspace <dir>` |
| 1 | 出分阶段计划 | `node scripts/tide-adopt.mjs plan --workspace <dir> --out docs/tide-adoption-plan.md` |
| 2 | 安全 bootstrap（只补缺、不覆盖） | `node scripts/tide-adopt.mjs bootstrap --workspace <dir> [--dry-run]`：缺则建 `verification/verification.yaml`(bindings:[]) + 报告/计划 |
| 3 | 蓝图基线 + 存量测试补挂 | `tide-explore` 写 `product-blueprints/<domain>.yaml`；`node scripts/tide-verification-audit.mjs --out verification/backfill-report.md` 找缺口，逐批登记 binding；每批 `node scripts/tide-verification.mjs validate` |
| 4 | CI + 视觉证据 | CI 固定 `tide-verification.mjs validate`、`run-node`、Playwright 证据模式（`PW_VERIFY_EVIDENCE_DIR`，截图+录屏）；UI 故事登记 `visual: true` 绑定，跨边界改动至少一条真实链路测试 |
| 5 | 可验证性门禁 + 交付节奏 | `node scripts/check-verifiability.mjs --base origin/main --head HEAD` 进 CI；需求走 `tide-flow`/`tide-sprint`，证据经 `sync`/`ingest` 进 `verification/iterations/` 与 `#/tide?view=evidence` |

## 范式迁移（存量/非本领域 → 当前范式）

- 先分四类：`node scripts/durability.mjs inventory`（policy 存在时）；`spec` 只发新版本、`fact` 只追加、`artifact`/`derived` 可重生；蓝图内容变化抬 `version`，不原地改旧版。
- 领域范式升级走 `node scripts/domain-pattern-transition.mjs plan|apply --pattern <id> --from <v> --to <v> [--domain <id>] [--write]`：一域一个 packet、先试点单域，共享 `domain-pattern-map.yaml` 只由 integrator 串行收口，禁止全仓大爆炸；0.5.0 的 `ability-kits`/`ability-composition` 已于 2027-01-01 全领域 active，后续范式仍按 draft 试点→逐域→active 推进。
- Ability 先抽 `ability/1` 规范（contract/skills/验收场景）作为 spec 新版本，再让 AI 在锁内重生实现；改规范或仅换实现都走 `durability.mjs ability-change` + 新版本；pack 只以 `abilityRefs` 引用 Ability、不复制代码；`node scripts/domain-pattern-transition.mjs validate-abilities` 校验。
- 收口：`node scripts/durability.mjs check` + `plan`（只重建 stale，不全仓手改 `@generated-by`）；`node scripts/check-domain-patterns.mjs --strict` 过门。

## 补挂规则（硬约束）

- 只挂**断言与场景 given/when/then 真正对应**的测试，禁止凑数；`evidenceMode: mock|mixed` 必须写 `note`，不得冒充 real。
- 新用户可见行为：必须有 `visual: true` Playwright 绑定 + 实际截图（`testInfo.attach`）与证据模式录屏。
- 历史缺口可分批补，不要求一次刷满；每批改完跑 `tide-verification validate` + 重新 `tide-adopt audit` 看等级变化。
- 临时豁免只能写 `verification/verifiability-waivers.json`（`files`/`reason`/`owner`/未来 `expires`），过期或字段缺失直接失败，不能口头豁免。
- `L4` = 六面机制齐全，不等于历史测试已全部补挂；继续按 `docs/tide-adoption-plan.md` 的 coverage 任务回补。

## Input

- `--workspace <dir>` 缺省当前仓库；对兄弟仓只读审计/计划可直接传路径。
- 用户只说“接入 Tide / 把老项目弄成 Tide”且未给路径、也未说明是审计还是直接改：先做只读 `audit` 并展示缺口，不乱改代码。
- 多个候选仓/领域不明确：列候选让用户选，不猜。

## Handle states

- **If audit 输出 L0/L1**：先补蓝图与验证清单骨架，不要把“已有测试全绿”说成 Tide 就绪。
- **If bootstrap 返回 skipped**：已有文件不会被覆盖；按报告继续补内容，不要手工删了重建。
- **If validate 失败**：按报错修 binding 悬空/重复场景/mock note/测试文件缺失，未绿不得宣称迁移完成。
- **If 历史覆盖仍低**：如实报 `boundScenarios/totalScenarios`，继续分批回补；不能拿 L4 当“全部验证完了”。

## Output

完成后向用户报告：
- 当前等级与 9 个门禁的 PASS/GAP 摘要，以及本次提升/仍缺的门禁；
- 产物路径：`docs/tide-adoption-report.md`、`docs/tide-adoption-plan.md`、本次新建/修改的绑定与测试；
- 复跑命令与真实输出摘要（validate/audit/check-verifiability）；
- 下一步 P0–P2 任务清单（从 plan 取，不超过 5 条）。

## Guardrails

- 不伪造蓝图、不伪造测试、不伪造截图/录屏/CI provenance；没有真实证据就说缺口。
- 不覆盖已有 `verification/verification.yaml` 或历史证据；bootstrap 只创建缺失文件。
- 不在审计报告里把“没检测到”写成“已通过”；不因仓库大/有存量红就跳过门禁。
- 不替代 `tide-flow`/`tide-sprint`：adopt 负责把项目接入 Tide 形态，日常需求交付仍走 Tide 流程。
