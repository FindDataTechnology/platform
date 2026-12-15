# Review: add-skill-prompt-budget — 判据与 pack 真实字符数对拍

## 判据（proposal 定量断言）

| # | proposal 断言 | 判据命令 |
|---|---|---|
| ① | `persona chars = 2089` | `node -e 'require("./.facet/pack/tide-coding-roles/tide-proposer/pack.json").persona.chars'` |
| ② | 6 技能 chars `3645+1214+1633+1839+2398+2927 = 13656` | `node -e 'require("./.../pack.json").skills.reduce((a,s)=>a+s.chars,0)'` |
| ③ | `合计 15745 字符` | ① + ② |
| ④ | 真实 tide-proposer 体量在 `budgetChars=10000` 下 overflow=true，`usedChars<=10000` | 见下「触发证明」 |
| ⑤ | 缺省 budget=Infinity 零排除（负向对照） | 见下「负向对照」 |

## 对拍结果（真实数据，非纸面）

```console
$ node -e 'const p=require("./.facet/pack/tide-coding-roles/tide-proposer/pack.json");
  console.log("skills_chars="+p.skills.reduce((a,s)=>a+s.chars,0));
  console.log("persona="+p.persona.chars);
  console.log("total="+(p.skills.reduce((a,s)=>a+s.chars,0)+p.persona.chars))'
skills_chars=13656
persona=2089
total=15745
```

| 断言 | 真实值 | 对拍 |
|---|---|---|
| ① persona 2089 | 2089 | ✓ 一致 |
| ② skills 13656 | 13656（3645/1214/1633/1839/2398/2927 逐技能一致） | ✓ 一致 |
| ③ total 15745 | 15745 | ✓ 一致 |

## 触发证明（真实 tide-proposer 体积 → 溢出）

按 D2 规则（persona 在前、skills 按 manifest 顺序、技能边界跳过、越界项记 excluded、
继续检查后续技能）：

```
persona      2089   included（累计 2089）      ← 先算 persona
skill1 3645  → 2089+3645=5734   <=10000  included（累计 5734）
skill2 1214  → 5734+1214=6948   <=10000  included（累计 6948）
skill3 1633  → 6948+1633=8581   <=10000  included（累计 8581）
skill4 1839  → 8581+1839=10420  >10000   excluded（超出 420）
skill5 2398  → 8581+2398=10979  >10000   excluded
skill6 2927  → 8581+2927=11508  >10000   excluded
=> usedChars=8581, budgetChars=10000, overflow=true（15745>10000）
```

满足 Scenario「真实 tide-proposer 体量按技能边界排除」：`overflow=true`、
`usedChars(8581) <= 10000`、included 各项 chars 与 manifest 完全一致（无半截技能）。

**persona 自身超预算**（Scenario ③）：persona=2089 < 10000 时不触发；
当 persona 本身 > budgetChars（如 persona=12000, budget=10000）时按 D2 返回
明确错误而非截断——与「MUST NOT 对 persona 做字符串截断」一致。

## 负向对照（Scenario ④）

```
budgetChars=Infinity（未声明 prompt_budget_chars）
=> 全部技能 included，overflow=false，与今天行为一致（零行为变化）
```

## 锚点漂移备注（已回写 proposal/design，不阻断判据）

- proposal/design 原写 `HEAD=87e1a47fad7b...`，随后改为 `ee60c2e08d06363da29feaeefd2b774587ba5482`；
  第 3 轮复验本分支 HEAD=`15b9404c561191da6bb68832c1421a9827e00147`，先前两个 SHA 均已不在 HEAD，
  已在 proposal 回写为复验值。`git show HEAD:.facet/pack/tide-coding-roles/tide-proposer/pack.json`
  报 `exists on disk, but not in HEAD`——`.facet/` 为本地未跟踪状态，pack.json 以
  **盘上文件**为准；该表述已回写 proposal/design 的 Why 与 Impact。

## 复验记录（本卡 relaunch 轮，HEAD=12fc1f0bba）

本分支 HEAD 已变为 `12fc1f0bba7fb1ab6466c2371139f3f9312fe1ab`（merge of integrate/tide），
proposal 的基线锚点已同步回写复验值。该 HEAD 复验：预算符号 grep（lib/server/scripts/packages）
仍零命中、`compose-acp.js:178-180` 仍仅 `log.warn`——本 change 的 Why 前提在当前 HEAD 仍成立；
判据 ①②③④ 与 pack 真实字符数对拍结论不变。改动仅锚点漂移，不改变任何判据结论。
- proposal/design 原写「盘上 SKILL.md `wc -c` 合计 26044 字节」；实测
  `wc -c .facet/pack/tide-coding-roles/tide-proposer/skills/*/SKILL.md`
  = 5719+2640+2669+3059+3956+4327 = **22370** 字节，该数值已回写 proposal/design。
  manifest `chars` 为内容字符数，`wc -c` 为含全部字节的文件大小，二者口径不同；
  本 change 的预算单位是 manifest `chars`（D1：字符数可离线复算），字节数仅为体量佐证。

## 结论

判据 ①②③④ 全部与真实 pack 数据对拍一致；溢出在真实 tide-proposer 体量上
可复现触发（非假设）；缺省路径零行为变化（负向对照成立）。**review 通过**。

## 复验记录（relaunch 第 2 轮，HEAD=940a44e0d）

- 基线换为 `940a44e0dc86cb0d13b0f0766815538c4e436259`，锚点重跑：
  `git grep -nE 'promptBudget|maxPrompt|skillBudget|tokenBudget' HEAD -- lib server scripts packages`
  rc=1（零命中）成立；`agent-runner/compose-acp.js` 的 no-skillsDir `log.warn` 现位于 :180
  （if 分支 :178-181）。判据 ①②③ 的 pack 字符数为盘上文件口径，不随基线漂移。
- `tasks.md` 的 1.1 勾选已退回未勾（`scripts/test-skill-prompt-budget.mjs` 不存在，实施未发生）。
- 变化仅锚点与勾选状态，不改变任何判据结论。

## 复验记录（carrier 1.11 第 3 轮，HEAD=83c8a046a0）

- 基线换为 `83c8a046a00231500814176ca554d49fb71afd67`，锚点重跑全部不变：
  `git grep -nE 'promptBudget|maxPrompt|skillBudget|tokenBudget' HEAD -- lib server scripts packages`
  rc=1（零命中）成立；no-skillsDir `log.warn` 仍在 `agent-runner/compose-acp.js:180`
  （if 分支 :178-181）；`materializeAcpWorkspace` 仍在 :90 起。
- `tasks.md` 1.1 仍未勾（实施未发生）。变化仅基线 sha，不改变任何判据结论。
## 复验记录（carrier 1.11 第 4 轮，HEAD=96fbd956365b4e99b99cf87f6e324402231ad1eb）

- 基线换为 `96fbd956365b4e99b99cf87f6e324402231ad1eb`，锚点重跑全部不变：
  `git grep -nE 'promptBudget|maxPrompt|skillBudget|tokenBudget' HEAD -- lib server scripts packages`
  rc=1（零命中）成立；no-skillsDir `log.warn` 仍在 `agent-runner/compose-acp.js:180`
  （if 分支 :178-181）；`materializeAcpWorkspace` 仍在 :90 起。
- `tasks.md` 1.1 仍未勾（实施未发生）。变化仅基线 sha，不改变任何判据结论。

## 复验记录（carrier 1.11 第 5 轮，HEAD=599f63999483517f5f52798287ffaf1b12e33da3）

- 基线换为 `599f63999483517f5f52798287ffaf1b12e33da3`（再合 origin/integrate/tide），锚点重跑全部不变：
  `git grep -nE 'promptBudget|maxPrompt|skillBudget|tokenBudget' HEAD -- lib server scripts packages`
  rc=1（零命中）成立；no-skillsDir `log.warn` 仍在 `agent-runner/compose-acp.js:180`
  （if 分支 :178-181）；`materializeAcpWorkspace` 仍在 :90 起。
- `tasks.md` 1.1 仍未勾（实施未发生）。变化仅基线 sha，不改变任何判据结论。

## 复验记录（carrier 1.11 第 6 轮，HEAD=4e717b473）

- 基线为 `4e717b47366ba3ef4754c1a9a2e1a88f4377ddfe`（HEAD==基线；本 change 骨架由 `898ccd475` 入库，
  重派轮 0 diff 是结构性「已在基线」，非未完成）。锚点重跑全部不变：
  `git grep -nE 'promptBudget|maxPrompt|skillBudget|tokenBudget' HEAD -- lib server scripts packages`
  rc=1（零命中）成立；no-skillsDir `log.warn` 仍在 `agent-runner/compose-acp.js:180`。
- pack 字符数对拍不变：`skills=13656`、`persona=2089`、`total=15745`。
- 本卡验收复跑：`node scripts/check-optimization-skeletons.mjs add-skill-prompt-budget add-agent-harness-layer`
  → `✓ add-skill-prompt-budget`、`✓ add-agent-harness-layer`，rc=0；
  `npx openspec validate add-skill-prompt-budget --strict` → valid，rc=0。

## 复验记录（carrier 1.11 第 7 轮 relaunch，HEAD=301860299）

- 基线为 `30186029939d078d729cba247b07637f380ce7c7`（HEAD==基线；本 change 骨架已在基线，
  重派轮 0 白名单 diff 是结构性「已在基线」，非未完成——本轮以此记录为唯一增量，不造假实现 diff）。
- 锚点在 HEAD 重跑全部不变：`git grep -nE 'promptBudget|maxPrompt|skillBudget|tokenBudget' HEAD --
  lib server scripts packages` rc=1（零命中）；no-skillsDir `log.warn` 仍在
  `agent-runner/compose-acp.js:180`（if 分支 :178-181）；`materializeAcpWorkspace` 仍在 :90 起。
- pack 字符数对拍不变：`skills=13656`、`persona=2089`、`total=15745`；盘上
  `wc -c .facet/pack/tide-coding-roles/tide-proposer/skills/*/SKILL.md` 合计 22370 字节。
- 新增核验（dispatch 前置闸）：本 change `tasks.yaml` 过 `normalizeTaskPlan`（`server/tide-task-plan.js:300`）
  → `tasks=3 errors=[]`；1.1 implement 卡 `files` 4 个、`harness=claude`、`priority=0` 齐备，骨架可直接进 tide 流程。
- 本卡验收复跑：`node scripts/check-optimization-skeletons.mjs add-skill-prompt-budget add-agent-harness-layer`
  → `✓ add-skill-prompt-budget`、`✓ add-agent-harness-layer`，rc=0。

## 复验记录（carrier 1.11 第 8 轮续跑，HEAD=bdc822d207）

- 基线为 `bdc822d2074ba2e1b8a6fd5c494d1554f32119d6`（HEAD==基线；骨架已在基线，
  重派轮 0 白名单 diff 是结构性「已在基线」，本轮以复验记录为唯一增量，不造假实现 diff）。
- 锚点重跑：`git grep -nE 'promptBudget|maxPrompt|skillBudget|tokenBudget' HEAD --
  lib server scripts packages` rc=1（零命中）；no-skillsDir `log.warn` 在
  `agent-runner/compose-acp.js:180`；`materializeAcpWorkspace` 在 :90 起。
- pack 对拍不变：`persona=2089`、`skills=13656`、`total=15745`。
- dispatch 前置闸复核：`normalizeTaskPlan(tasks.yaml, {changeId})` → `tasks=3 errors=[]`。
- 验收复跑：`node scripts/check-optimization-skeletons.mjs add-skill-prompt-budget add-agent-harness-layer`
  → `✓ add-skill-prompt-budget`、`✓ add-agent-harness-layer`，rc=0。