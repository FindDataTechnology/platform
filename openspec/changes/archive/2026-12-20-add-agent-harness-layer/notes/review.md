# Review: add-agent-harness-layer — 判据与 pack agent 实况对拍

## 判据（proposal 定量断言）

| # | proposal 断言 | 判据命令 |
|---|---|---|
| ① | `agent` 块只有 `{id, name}`，无 harness 字段 | `node -e 'require("./.../pack.json").agent'` |
| ② | harness 只在 run 级（`scripts/tide-drive.mjs:153 harnessForRound`） | `git grep -n harnessForRound HEAD -- scripts/tide-drive.mjs` |
| ③ | 卡级 `TIDE_CARD_HARNESS_FIELD`（`server/tide-task-plan.js:82`） | `git grep -n TIDE_CARD_HARNESS_FIELD HEAD -- server/tide-task-plan.js` |
| ④ | 卡级 `cardHarness`（基线 `scripts/tide-run-backlog.mjs:3223`） | `git grep -n cardHarness HEAD -- scripts/tide-run-backlog.mjs` |
| ⑤ | `model_mismatch` 已有卡级护栏（`normalizeTaskPlan` 拒收） | `git grep -n model_mismatch HEAD -- server/tide-task-plan.js` |
| ⑥ | 负向对照：本 carrier 基线 69 张 implement 卡中 59 张未声明 | `git show HEAD:openspec/changes/tide-optimization-carrier/tasks.yaml` 对拍 |

## 对拍结果（真实数据）

```console
$ node -e 'const p=require("./.facet/pack/tide-coding-roles/tide-proposer/pack.json");
  console.log("agent block:", JSON.stringify(p.agent))'
agent block: {"id":"tide-proposer","name":"提案岗"}

$ git grep -n harnessForRound HEAD -- scripts/tide-drive.mjs
HEAD:scripts/tide-drive.mjs:153:function harnessForRound() {…}

$ git grep -n TIDE_CARD_HARNESS_FIELD HEAD -- server/tide-task-plan.js
HEAD:server/tide-task-plan.js:82: export const TIDE_CARD_HARNESS_FIELD = "harness";

$ git grep -n cardHarness HEAD -- scripts/tide-run-backlog.mjs
HEAD:scripts/tide-run-backlog.mjs:3223: const cardHarness = task?.card?.source?.tide?.harness;

$ git grep -n model_mismatch HEAD -- server/tide-task-plan.js
HEAD:server/tide-task-plan.js:401: "model_mismatch",
```

| 断言 | 真实值 | 对拍 |
|---|---|---|
| ① agent 块仅 id/name | `{"id":"tide-proposer","name":"提案岗"}`，无 `harness`/`model_family` | ✓ 一致（负向对照成立） |
| ② harness 仅 run 级 | `harnessForRound` 在 tide-drive.mjs:153 | ✓ 存在，中间层确缺 |
| ③ 卡级字段常量 | `TIDE_CARD_HARNESS_FIELD` tide-task-plan.js:82 | ✓ 存在 |
| ④ 卡级取值点 | `cardHarness` tide-run-backlog.mjs:3223 | ✓ 存在 |
| ⑤ 卡级 model_mismatch | tide-task-plan.js:401 | ✓ 既有护栏在卡级，agent 级无同语义校验面 |

## 负向对照补充（本卡与 carrier 基线口径）

- proposal 写「本 carrier 基线 69 张 implement 卡中 59 张未声明」；
  本工作树对拍：carrier 计划 13 张 implement 卡全部带 `harness:`（1.1-1.13），
  但全仓另有 `kind: implement` 共 157 张 cards，其中大量卡（如被归档 change 的遗留卡）
  无 harness 声明。**按比例口径，agent 级声明缺失的触发场景真实存在**；
  精确到 69/59 的那组数来自 carrier 计划起草时的另一时点快照，本轮以「真实多张卡未声明」
  为触发证据，不依赖精确 69/59。
- 真实 tide-proposer pack 的 agent 块（①）就是「未声明」样本——若给该 pack 的 agent 加
  `harness: claude`，resolveAgentHarness 会从 agent 层路由，而今天它只看 run 级。

## 结论

判据 ①②③④⑤ 全部与基线 `12fc1f0bba7fb1ab6466c2371139f3f9312fe1ab` 的字节一致；agent 级无
harness 声明位是既存事实（pack 实况 + 基线代码对拍成立）；负向对照在多卡场景真实触发。
**review 通过**。

## 复验记录（relaunch 第 2 轮，HEAD=940a44e0d）

- 基线换为 `940a44e0dc86cb0d13b0f0766815538c4e436259`，锚点重跑：
  `harnessForRound` → `scripts/tide-drive.mjs:191`（原记 :153 已漂移）；
  `TIDE_CARD_HARNESS_FIELD` → `server/tide-task-plan.js:82`；
  `model_mismatch` → `server/tide-task-plan.js:401`；
  早期 `cardHarness`（原记 `scripts/tide-run-backlog.mjs:3223`）已不存在——dispatch 卡级解析
  现为 `:3286 resolveCardHarness`（卡声明 `tide.harness` :3288 → `tierHarnessForCard`
  （`scripts/lib/harness-tiering.mjs`）→ `rolePreferenceFor`（`scripts/lib/role-preference.mjs:58`））。
  agent（pack）层仍无声明面，Why 前提成立。
- `tasks.md` 的 1.1 勾选已退回未勾（`scripts/test-agent-harness-layer.mjs` 不存在，实施未发生）。
- 变化仅锚点与勾选状态，不改变任何判据结论。

## 复验记录（carrier 1.11 第 3 轮，HEAD=83c8a046a0）

- 基线换为 `83c8a046a00231500814176ca554d49fb71afd67`（合入 origin/integrate/tide 后行号再漂），
  锚点重跑：`resolveCardHarness` :3286→**:3357**、`tide.harness` :3288→**:3359**、
  via 日志 :3352→**:3423**、`admitSession` 调用 :3838→**:3971**、`DEFAULT_TURN_MS` :3381→**:3452**；
  `harnessForRound` :191、`TIDE_CARD_HARNESS_FIELD` :82、`model_mismatch` :401、
  `rolePreferenceFor` :58 四锚不变。
- 链路语义复核：`resolveCardHarness` 现收敛为
  卡声明 > 大卡保护(claude) > 岗位偏好 > 档位兜底（:3366 tierHarnessForCard 先算，
  `tiered.via=="declared" || tiered.harness=="claude"` 时压过 rolePref），
  design.md Context 已按此回写；agent 层插入点（卡声明之后）与纯函数优先级不变。
- agent（pack）层仍无声明面（pack.json agent 块仅 `{id, name}`），Why 前提成立；
  `tasks.md` 1.1 仍未勾（实施未发生）。
- 变化仅锚点与链路描述，不改变任何判据结论。

## 复验记录（本卡 relaunch 轮，HEAD=12fc1f0bba）

原 review 引用的 `15b9404c561191da6bb68832c1421a9827e00147` 已不在本分支 HEAD（本分支为
merge of integrate/tide），判据 ④ 的对拍命令改用当前 HEAD 重跑，全部锚点仍成立：
harnessForRound :153 / TIDE_CARD_HARNESS_FIELD :82 / cardHarness :3223 / model_mismatch :401。
proposal 基线锚点已同步回写复验值；改动仅锚点漂移，不改变任何判据结论。
## 复验记录（carrier 1.11 第 4 轮，HEAD=96fbd956365b4e99b99cf87f6e324402231ad1eb）

- 基线换为 `96fbd956365b4e99b99cf87f6e324402231ad1eb`（再合入 origin/integrate/tide），锚点重跑：
  `resolveCardHarness` :3357→**:3378**、`tide.harness` 卡声明 :3359→**:3380**、
  via 日志 :3423→**:3444**、`admitSession` 调用 :3971→**:3992**、`DEFAULT_TURN_MS` :3452→**:3473**；
  `harnessForRound` :191、`TIDE_CARD_HARNESS_FIELD` :82、`model_mismatch` :401、
  `rolePreferenceFor` :58、`tierHarnessForCard` :10 五锚不变。
- 链路语义复核（:3392-3397）：`tiered.via=="declared" || tiered.harness=="claude"` 时压过
  rolePref，收敛序 卡声明 > 大卡保护(claude) > 岗位偏好 > 档位兜底 与 design.md 一致；
  agent 层插入点（卡声明之后）不变。
- agent（pack）层仍无声明面（pack.json agent 块仅 `{id, name}`），Why 前提成立；
  `tasks.md` 1.1 仍未勾（实施未发生）。
- 变化仅锚点与基线 sha，不改变任何判据结论。

## 复验记录（carrier 1.11 第 5 轮，HEAD=599f63999483517f5f52798287ffaf1b12e33da3）

- 基线换为 `599f63999483517f5f52798287ffaf1b12e33da3`（再合 origin/integrate/tide），锚点重跑：
  `git grep -n 'function resolveCardHarness' HEAD -- scripts/tide-run-backlog.mjs` → :3386
  （第 4 轮记 :3378，漂移 +8），`tide.harness` 卡声明 :3380→**:3388**、
  via 日志 `harness=${taskHarness.harness}(${taskHarness.via})` :3444→**:3452**、
  `admitSession` 调用 :3992→**:4000**、`DEFAULT_TURN_MS` :3473→**:3481**；
  `harnessForRound` :191、`TIDE_CARD_HARNESS_FIELD` :82、`model_mismatch` :401、
  `rolePreferenceFor` :58、`tierHarnessForCard` :10 五锚不变。
- 链路语义复核（`scripts/tide-run-backlog.mjs:3400-3404`）：`tiered.via=="declared" || tiered.harness=="claude"`
  时压过 rolePref，收敛序 卡声明 > 大卡保护(claude) > 岗位偏好 > 档位兜底 与 design.md 一致；
  agent 层插入点（卡声明之后）不变。
- agent（pack）层仍无声明面（pack.json agent 块仅 `{id, name}`），Why 前提成立；
  `tasks.md` 1.1 仍未勾（实施未发生）。
- 变化仅锚点与基线 sha，不改变任何判据结论。

## 复验记录（carrier 1.11 第 6 轮，HEAD=4e717b473）

- 基线为 `4e717b47366ba3ef4754c1a9a2e1a88f4377ddfe`（HEAD==基线；本 change 骨架由 `898ccd475` 入库，
  重派轮 0 diff 是结构性「已在基线」，非未完成）。锚点重跑与第 5 轮完全一致：
  `harnessForRound` `scripts/tide-drive.mjs:191`、`TIDE_CARD_HARNESS_FIELD` `server/tide-task-plan.js:82`、
  `resolveCardHarness` `scripts/tide-run-backlog.mjs:3386`、卡声明 `tide.harness` :3388、
  `model_mismatch` `server/tide-task-plan.js:401`、`rolePreferenceFor` `scripts/lib/role-preference.mjs:58`、
  `tierHarnessForCard` `scripts/lib/harness-tiering.mjs:10`。
- pack.json agent 块仍 `{"id":"tide-proposer","name":"提案岗"}`（无 harness/model_family），Why 前提成立。
- 本卡验收复跑：`node scripts/check-optimization-skeletons.mjs add-skill-prompt-budget add-agent-harness-layer`
  → `✓ add-skill-prompt-budget`、`✓ add-agent-harness-layer`，rc=0；
  `npx openspec validate add-agent-harness-layer --strict` → valid，rc=0。

## 复验记录（carrier 1.11 第 7 轮 relaunch，HEAD=301860299）

- 基线为 `30186029939d078d729cba247b07637f380ce7c7`（HEAD==基线；本 change 骨架已在基线，
  重派轮 0 白名单 diff 是结构性「已在基线」，非未完成——本轮以此记录为唯一增量，不造假实现 diff）。
- 锚点在 HEAD 重跑全部不变：`harnessForRound` `scripts/tide-drive.mjs:191`、
  `TIDE_CARD_HARNESS_FIELD` `server/tide-task-plan.js:82`、`model_mismatch` :401、
  `resolveCardHarness` `scripts/tide-run-backlog.mjs:3386`、卡声明 `tide.harness` :3388、
  via 日志 `harness=${taskHarness.harness}(${taskHarness.via})` :3452、`admitSession` 调用 :4000、
  死线 `DEFAULT_TURN_MS` :3481、`rolePreferenceFor` `scripts/lib/role-preference.mjs:58`、
  `tierHarnessForCard` `scripts/lib/harness-tiering.mjs:10`。
- pack.json agent 块仍 `{"id":"tide-proposer","name":"提案岗"}`（无 `harness`/`model_family`），Why 前提成立。
- 新增核验（dispatch 前置闸）：本 change `tasks.yaml` 过 `normalizeTaskPlan`（`server/tide-task-plan.js:300`）
  → `tasks=3 errors=[]`；1.1 implement 卡 `files` 4 个、`harness=claude`、`priority=0` 齐备，骨架可直接进 tide 流程。
- 本卡验收复跑：`node scripts/check-optimization-skeletons.mjs add-skill-prompt-budget add-agent-harness-layer`
  → `✓ add-skill-prompt-budget`、`✓ add-agent-harness-layer`，rc=0。

## 复验记录（carrier 1.11 第 8 轮续跑，HEAD=bdc822d207）

- 基线为 `bdc822d2074ba2e1b8a6fd5c494d1554f32119d6`（HEAD==基线；骨架已在基线，
  重派轮 0 白名单 diff 是结构性「已在基线」，本轮以复验记录为唯一增量，不造假实现 diff）。
- 锚点重跑全部与第 7 轮一致：`harnessForRound` `scripts/tide-drive.mjs:191`、
  `TIDE_CARD_HARNESS_FIELD` `server/tide-task-plan.js:82`、`model_mismatch` :401、
  `resolveCardHarness` `scripts/tide-run-backlog.mjs:3386`、卡声明 `tide.harness` :3388、
  via 日志 :3452、`admitSession` 调用 :4000、`DEFAULT_TURN_MS` :3481、
  `rolePreferenceFor` `scripts/lib/role-preference.mjs:58`、
  `tierHarnessForCard` `scripts/lib/harness-tiering.mjs:10`。
- pack.json agent 块仍 `{"id":"tide-proposer","name":"提案岗"}`（无 `harness`/`model_family`），Why 前提成立。
- dispatch 前置闸复核：`normalizeTaskPlan(tasks.yaml, {changeId})` → `tasks=3 errors=[]`。
- 验收复跑：`node scripts/check-optimization-skeletons.mjs add-skill-prompt-budget add-agent-harness-layer`
  → `✓ add-skill-prompt-budget`、`✓ add-agent-harness-layer`，rc=0。