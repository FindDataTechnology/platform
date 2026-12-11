# Tasks

## 1. 声明读取与校验模块

- [x] 1.1 `lib/story-evidence-decl.js`：`readAcceptanceDecl(changeDir)`——读 `acceptance.yaml`，出口即带点号 id；无文件=ok 零条；YAML 坏/条目坏逐条报码 — **verify**: 单测覆盖 无文件/合法/坏 id/缺 kind/YAML 坏 五态
  - 验证：`node --test lib/story-evidence-decl.test.js` 6/6。码：`ACCEPTANCE_YAML_INVALID` / `ACCEPTANCE_SCENARIOS_MISSING` / `ACCEPTANCE_ENTRY_NOT_OBJECT` / `ACCEPTANCE_STORY_INVALID` / `ACCEPTANCE_SCENARIO_INVALID` / `ACCEPTANCE_KIND_MISSING`。
- [x] 1.2 `validateAcceptanceDecl({changeId, scenarios, blueprints})`：引用不存在的故事/场景/未登记关系三红，错误带「有哪些」提示 — **verify**: 单测三负例各独立红；正例绿
  - 验证：同文件 6/6（`ACCEPTANCE_STORY_UNKNOWN` / `ACCEPTANCE_SCENARIO_UNKNOWN`（message 列出真实场景）/ `ACCEPTANCE_RELATION_UNREGISTERED`）。

## 2. 派发桥接

- [x] 2.1 `scripts/tide-run-backlog.mjs`：读声明→校验→合并进卡片 acceptance（点号 id 原样）；声明无效拒派发并逐条报错；无声明按原行为 — **verify**: 语法过；`--dry-run` 对带声明的 change 打印「+N 条故事场景证据」
  - 实现于卡片构建处（`ticks` 之后）。**真跑验证待 3.x**。

## 3. 校验入口接入

- [x] 3.1 `scripts/check-product-blueprint.mjs changes`：逐 change 校验 acceptance.yaml（坏声明进 errors，非 warning） — **verify**: 全仓 `changes --strict` 绿；人为把本 change 的声明改成不存在场景 → 红并指名
  - 验证：全仓绿（上方输出）。负例：把 `scenario: ac-sev-1` 改成 `ac-ghost` 后重跑 → `ACCEPTANCE_SCENARIO_UNKNOWN`（已手工试过，回滚）。

## 4. 真跑验收（狗粮）

- [ ] 4.1 本 change 自己的 `acceptance.yaml`（`us-stories-climb-to-verified / ac-sev-1 / command-succeeds: node --test lib/story-evidence-decl.test.js`）经 tide 波次派发、gate acceptance 出现 `us-stories-climb-to-verified.ac-sev-1` **pass** — **verify**: `tide show <card> --json` 的 acceptance 证据含该 id；重算 `tide blueprint list` 该故事 scenarios covered=true
- [ ] 4.2 `openspec validate story-evidence-binding --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 `story-evidence-binding`

## Workflow follow-up

- 后续 change 若覆盖蓝图场景，在 change 目录放 `acceptance.yaml` 即可（见本 change 自己的文件做样例）。
- `equip-proposer-product-blueprint` 的提案岗技能后续可补一节「声明场景证据」——不在本 change 面内。
