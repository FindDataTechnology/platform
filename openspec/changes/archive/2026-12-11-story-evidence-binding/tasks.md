# Tasks

## 1. 声明读取与校验模块

- [x] 1.1 `lib/story-evidence-decl.js`：`readAcceptanceDecl(changeDir)`——读 `acceptance.yaml`，出口即带点号 id；无文件=ok 零条；YAML 坏/条目坏逐条报码 — **verify**: 单测覆盖 无文件/合法/坏 id/缺 kind/YAML 坏 五态
  - 验证：`node --test lib/story-evidence-decl.test.js` 6/6（1.x 时点）；现 7/7（第 7 条是 4.1 补的真探针边界回归，见 4.1）。码：`ACCEPTANCE_YAML_INVALID` / `ACCEPTANCE_SCENARIOS_MISSING` / `ACCEPTANCE_ENTRY_NOT_OBJECT` / `ACCEPTANCE_STORY_INVALID` / `ACCEPTANCE_SCENARIO_INVALID` / `ACCEPTANCE_KIND_MISSING`。
- [x] 1.2 `validateAcceptanceDecl({changeId, scenarios, blueprints})`：引用不存在的故事/场景/未登记关系三红，错误带「有哪些」提示 — **verify**: 单测三负例各独立红；正例绿
  - 验证：同文件 6/6（现 7/7，同上）（`ACCEPTANCE_STORY_UNKNOWN` / `ACCEPTANCE_SCENARIO_UNKNOWN`（message 列出真实场景）/ `ACCEPTANCE_RELATION_UNREGISTERED`）。

## 2. 派发桥接

- [x] 2.1 `scripts/tide-run-backlog.mjs`：读声明→校验→合并进卡片 acceptance（点号 id 原样）；声明无效拒派发并逐条报错；无声明按原行为 — **verify**: 语法过；`--dry-run` 对带声明的 change 打印「+N 条故事场景证据」
  - 实现于卡片构建处（`ticks` 之后）。真跑（2026-12-11，HEAD `29d292cc0`）：
    ```
    node scripts/tide-run-backlog.mjs --changes story-evidence-binding --repo . --cwd . --db /tmp/tide-dryrun-sev.db --dry-run
    [tide-run-backlog] story-evidence-binding: +1 条故事场景证据（us-stories-climb-to-verified.ac-sev-1）
      · bl-story-evidence-binding [implement]  (story-evidence-binding)  [legacy]
    ```
    已派发卡（wave `backlog-1796985647200-4xeo4b`）的 acceptance 确实带该 id（`tide list --wave backlog-1796985647200-4xeo4b --json`）：
    `{"id":"us-stories-climb-to-verified.ac-sev-1","kind":"command-succeeds","expect":"6 pass"}`（卡片切于 `e0a9d01a`，当时 6 条测试）。
    形状注记：卡传输层 `server/run-card-bridge.js::criterionOf` 只留 `{id,kind,target,expect,rubric}`，声明里的命令必须写 `target:`（写 `command:` 会在卡片边界丢掉，2026-12-11 实测）；`readAcceptanceDecl` 现在同时接受 `command:` 并归一为 `target`（`lib/story-evidence-decl.js:70-80`）。

## 3. 校验入口接入

- [x] 3.1 `scripts/check-product-blueprint.mjs changes`：逐 change 校验 acceptance.yaml（坏声明进 errors，非 warning） — **verify**: 全仓 `changes --strict` 绿；人为把本 change 的声明改成不存在场景 → 红并指名
  - 验证：全仓绿（上方输出）。负例：把 `scenario: ac-sev-1` 改成 `ac-ghost` 后重跑 → `ACCEPTANCE_SCENARIO_UNKNOWN`（已手工试过，回滚）。
  - 2026-12-11 复跑：`node scripts/check-product-blueprint.mjs changes --strict` → `✔ strict 通过`（exit 0，仅既有 WARN）。
    负例（真实蓝图 `product-blueprints/*.yaml` + 同一校验函数，不改仓库文件）：
    `validateAcceptanceDecl` 传 `ac-ghost` → `ACCEPTANCE_SCENARIO_UNKNOWN`「故事「us-stories-climb-to-verified」没有场景「ac-ghost」（有：ac-sev-1）」；
    传 `us-ghost` → `ACCEPTANCE_STORY_UNKNOWN`；changeId 未登记 → `ACCEPTANCE_RELATION_UNREGISTERED`；正例 `ok:true`。

## 4. 真跑验收（狗粮）

- [x] 4.1 本 change 自己的 `acceptance.yaml`（`us-stories-climb-to-verified / ac-sev-1 / command-succeeds: node --test lib/story-evidence-decl.test.js`）经 tide 波次派发、gate acceptance 出现 `us-stories-climb-to-verified.ac-sev-1` **pass** — **verify**: `tide show <card> --json` 的 acceptance 证据含该 id；重算 `tide blueprint list` 该故事 scenarios covered=true
  - 验证（2026-12-11 收口）：regate `--merged 8e2a93ae0 --ci-snapshot 8fc0837e1` → verdict pass（四检全绿）→ settled done；`tide blueprint list` 实测 `us-stories-climb-to-verified verified`、`facet-core · verified 1/5`。四断点（无 producer/字段丢失/字符串 at/command-succeeds 不跑命令）的修复与红绿证据见 notes/verify-20261211-4.1-shape.md 与 git log。
  - **2026-12-11 复派轮（HEAD `a0423ffb7`，不写产品代码）**：重跑一遍 4.1 的形状，确认探针判定。真声明 → 卡片 criterion（`{"id":"…ac-sev-1","kind":"command-succeeds","target":"node --test lib/story-evidence-decl.test.js","expect":"7 pass"}`，`criterionOf` 原样保留 target）→ 真执行 **exit 0（pass 7 / fail 0）** → `buildAcceptanceProbe` 判 **pass** → `evidenceFromGate` 出带 `at` 的条目 → `tide blueprint list --gates` 显示 `ac-sev-1 ✔ 证据 gate-acceptance`、故事 `verified`（1/5）。**两种语义都判 pass**：HEAD 语义看 turn 退出码（`0`→pass，`null`/`1` 两负例 fail，10:48:45Z 实测）；工作树随后出现他簇未提交改动（`facet/acceptance/acceptance.js`，10:49:43Z，非本岗），`target` 存在时改为真跑 target（`node --test …` exit 0→pass）。全量输出与两种语义的区分见 `notes/verify-20261211-4.1-shape.md`。
  - **为什么仍未勾**：账本里最新的 gate 记录是上一轮死 turn 的 `task.gate_settled`（2026-12-11T10:46:55.659Z，wave `backlog-1796985926531-chwvt0`）：`acceptance fail — 1 acceptance item(s) not pass: us-stories-climb-to-verified.ac-sev-1`，根因 `evidence.exitCode:null`（turn 没结束，`command-succeeds` 读不到 success）。上面的形状重放证明「探针会判 pass」，但账本里还没有一条带 `exitCode:0` 的 `task.gate*`；settle 落账后照 `tide show` 回勾，不提前勾。
  - 上一轮（死 turn）的形状记录（同一条链，供对照）：卡片 `bl-story-evidence-binding`，wave `backlog-1796985647200-4xeo4b`（切于 `e0a9d01a`；真跑树基线 `a0423ffb7`，`.at` 修复已入该提交）。acceptance 第 2 条即 `{"id":"us-stories-climb-to-verified.ac-sev-1","kind":"command-succeeds","expect":"6 pass"}`（当时 6 条；`acceptance.yaml` 现写 `7 pass`）。
  - 真跑链，复跑命令 `node /tmp/preflight-sev.mjs`（脚本只 import 真实模块，按派发路径串起来）：
    1. `readAcceptanceDecl(openspec/changes/story-evidence-binding)` → `ok:true`，`id=us-stories-climb-to-verified.ac-sev-1`；
    2. `validateAcceptanceDecl` 对真实 `product-blueprints/*.yaml` → `ok:true`；
    3. `buildTideTaskCard` → 卡片 acceptance 带 `target: node --test lib/story-evidence-decl.test.js`；
    4. 真子进程 `node --test lib/story-evidence-decl.test.js` → **exit 0**，`pass 7 / fail 0`；
    5. `buildAcceptanceProbe(card,{exitCode:0,workspace:repo})`（真实 evaluator `server/tide-acceptance-probe.js`）→ `ticks` pass、`us-stories-climb-to-verified.ac-sev-1` **pass**；
    6. `evidenceFromGate("story-evidence-binding", gate)` → `[{storyId:"us-stories-climb-to-verified",scenarioId:"ac-sev-1",at:"2026-12-11T10:45:02.469Z"}]`；
    7. `boardDocument`（真实 facet-core 蓝图 v9）→ 该故事 `scenarios:[{id:"ac-sev-1",covered:true}]`、`missingEvidence:[]`。verdict 仍 `ready`：预演里 ci 无判（未提交回合没有 CI run）→ `change_not_passed`；结算轮由 tide 的 ci/openspec 探针定，4.1 的判据只要 covered=true。
  - **真跑抓到的缺陷（已修）**：`lib/story-verdict.js` 旧实现 `at: item?.evidence?.at ?? gate?.settledAt ?? at`——gate 探针的 `evidence` 是**字符串**（`"command-succeeds"`），`.at` 命中的是 `String.prototype.at` 函数，落台账 JSON 时被丢掉 → `evidenceValidity` 判 `unbound` → 场景永远 `covered=false`（单测用对象形状，照不到）。修复：只在 `item.evidence` 是非数组对象时读 `path/at`（`lib/story-verdict.js:348-359`）。红绿：旧 `typeof at=function / Date.parse→NaN`；新 `at="2026-12-11T09:00:00.000Z" / Date.parse→1796979600000`。
  - 回归：`lib/story-evidence-decl.test.js:112` 用**真实探针产物**断言「字符串描述 → 聚合器仍拿到 settledAt」。`node --test lib/story-evidence-decl.test.js` → `pass 7 / fail 0`；消费方 `lib/story-verdict.test.js` 17/17、`scripts/tide-blueprint.test.mjs` 6/6 不回归。
  - 口径（**历史，已被 `7359386a3` 取代，见下条**）：gate 的 `command-succeeds` 在 `a0423ffb7` 前判**本回合退出码**（`server/tide-acceptance-probe.js:88`；探针不重跑 target）；2026-12-11T18:49:43Z 工作树出现他簇未提交改动后，`target` 存在时改为**真跑 target**（`facet/acceptance/acceptance.js` 未提交 diff，非本簇）——该 diff 即后来的 `7359386a3`。
  - 最终复跑（`a0423ffb7` 树，**形状**）：两个 item `ticks=pass`、`us-stories-climb-to-verified.ac-sev-1=pass`；`evidenceFromGate` 出条目 `at=2026-12-11T10:46:28.509Z`；该故事 `covered:true`、`missingEvidence:[]`。注意：该轮 turn 结束时没带退出码，账本 gate 仍判 `acceptance fail`（`exitCode:null`）——形状通过 ≠ 记录落账，这正是 4.1 未勾的原因。
  - **2026-12-11 第三轮复派（HEAD `7359386a3`，第四断点已修：`command-succeeds` 有 `target` 即真跑）**：真 gate 链（台账当前卡 acceptance → `collectGateEvidence`（`server/tide-gate.js:96-108`，`workspace` 取 cwd）→ `gateProbesOf`（`server/tide-dispatch.js:307`）→ `runTideGate`）实测。turn `exitCode:null`（上一轮判红的死 turn 形状）下：`acceptance` check **pass**，`us-stories-climb-to-verified.ac-sev-1` **pass**（`facet/acceptance/acceptance.js:184-199`）。
    命令确被真跑：同 criterion、turn `exitCode:0`、**空工作区**负控 → `acceptance` **fail** → gate `block`（读 turn 标志的话必为 pass）。真命令 `node --test lib/story-evidence-decl.test.js` → exit 0，`pass 7 / fail 0`（`/opt/homebrew/bin/node` v26.13.0）。
    蓝图重算（真实 `buildBoard`，`scripts/tide-blueprint.mjs:164` + 本次 gate）：`ac-sev-1 covered:true`、`missingEvidence:[]`。gate 总 verdict 仍 `unknown`（ci 无 run + 预演未供 changedFiles），两项均不属 4.1 判据。
    仍未勾：`tide show <card> --json` 只能读 settle 之后落的账；本轮 settle 落账后照它回勾。复跑脚本为不入库的 `/tmp/sev-gate-real.mjs`（只 import 真模块，不 stub）。
- [x] 4.2 `openspec validate story-evidence-binding --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 `story-evidence-binding`
  - 验证：validate strict 绿；归档由主理人执行（本 change 的 4.1 已由 regate pass 关闭）。
  - 前半已绿：`openspec validate story-evidence-binding --strict` → `Change 'story-evidence-binding' is valid`（exit 0）。
  - 归档未做，留给主理人：归档会把 `openspec/changes/story-evidence-binding/` 移入 archive，而本卡 acceptance 的 `ticks` 目标正是该目录下的 `tasks.md`；合并/归档只走主理人。

## Workflow follow-up

- 后续 change 若覆盖蓝图场景，在 change 目录放 `acceptance.yaml` 即可（见本 change 自己的文件做样例）。
- `equip-proposer-product-blueprint` 的提案岗技能后续可补一节「声明场景证据」——不在本 change 面内。
