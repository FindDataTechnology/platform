---
story: none
story_exempt_reason: "纯工具/测试基建：pack 提示词预算=平台注入机制面（不直接交付产品故事），产品故事由 pack 自身的用户场景承接"
---
# Proposal: add-skill-prompt-budget

## Why（数据）

- **真实提示词体量已过万字符且无上限**：盘上
  `.facet/pack/tide-coding-roles/tide-proposer/pack.json`（`.facet/` 为本地未跟踪目录，不能
  用 `git show HEAD:` 取证）声明 6 个技能，chars 合计
  `3645+1214+1633+1839+2398+2927=13656`，加 persona `2089`
  = **15745 字符**；盘上 SKILL.md 实测 `wc -c` 合计 22370 字节。每多装一个 pack 技能，
  注入到下线的提示词只增不减，没有配额、没有溢出报告。
- **无预算代码面**：`grep -rn 'promptBudget\|maxPrompt\|skillBudget\|tokenBudget' lib server scripts packages`
  （HEAD 工作树，rc=1 零命中）——没有任何地方对 persona+skills 注入量做上限或诊断。
- **无 skillsDir 的 harness 是静默丢弃而非超预算报错**：`agent-runner/compose-acp.js:178-180`
  仅 `log.warn`，技能未落盘但会话照常启动（该处是已归档 change 的既有行为，不作为本 change 的修复对象；
  本 change 只提供**预算可见性**，把「注入多少/超限没注入」变成可审计数据）。
- **负向对照**：一个 3 技能、合计 4k 字符的小 pack 今天和 15.7k 字符的 tide-proposer
  走完全相同的注入路径，没有任何信号告诉调用方「已接近/超过预算」；因此本 change 会在这两类真实 pack 上触发，
  不是纸面问题。

## What Changes

1. **纯函数 `budgetSkillPrompt({ persona, skills, budgetChars })`**（新文件
   `scripts/lib/skill-prompt-budget.mjs`，无 IO）：按确定顺序（persona 在前、skills 按 manifest 顺序）
  累计字符数，超出 `budgetChars` 时**在技能边界**停（不切半个技能），返回
   `{ included: string[], excluded: [{name, chars, reason}], usedChars, budgetChars, overflow }`。
   persona 超预算时单独报错，不静默裁掉。
2. **可选字段 `prompt_budget_chars`**：pack manifest 的 `agent` 块允许正整数；缺省时取哨兵
   `Infinity`（行为零变化，legacy pack 不回归）。数值非法（0/负数/非整数）由 `validateTaskPlan`
  同类校验硬拒。
3. **诊断输出**：`drive`/dispatch 汇总打印 `skill-prompt: used=<n> budget=<m> excluded=<names>`；
   超限时 `overflow=true` 且**exit code 不变**（只报告不改派发决策）。
4. **不做**：不改 `agent-runner/compose-acp.js` 的落盘/丢弃逻辑；不按 token 计费；
   不引入新 MCP 工具；不自动删技能。

## Impact

- 代码面：`scripts/lib/skill-prompt-budget.mjs`（新）、`scripts/test-skill-prompt-budget.mjs`（新）、
  `lib/pack-manifest.js`（字段解析）、`scripts/tide-run-backlog.mjs`（汇总打印）。
- 行为面：未声明 `prompt_budget_chars` 的 pack 零变化（budget=Infinity，永不 excluded）。
- 基线锚点：本轮复验基线 HEAD=`599f63999483517f5f52798287ffaf1b12e33da3`（早期立账先后写
  `ee60c2e08d06363da29feaeefd2b774587ba5482`、`15b9404c561191da6bb68832c1421a9827e00147`、
  `12fc1f0bba7fb1ab6466c2371139f3f9312fe1ab`、`940a44e0dc86cb0d13b0f0766815538c4e436259`、
  `83c8a046a00231500814176ca554d49fb71afd67`、`96fbd956365b4e99b99cf87f6e324402231ad1eb`，
  均已不在本分支 HEAD，以本轮复验值为准）。
  该 HEAD 复验锚点仍成立：`git grep -nE 'promptBudget|maxPrompt|skillBudget|tokenBudget' HEAD --
  lib server scripts packages` rc=1 零命中、`agent-runner/compose-acp.js:180` 仍仅 `log.warn`
  （if 分支 :178-181）。pack.json 不在任何提交中，字符数取自
  盘上 `.facet/pack/tide-coding-roles/tide-proposer/pack.json` 与
  `wc -c .facet/pack/tide-coding-roles/tide-proposer/skills/*/SKILL.md`。

## 判据

- `node --test scripts/test-skill-prompt-budget.mjs` rc=0，覆盖：① 小 pack（3 技能 4k）`overflow=false`
  且 `excluded=[]`；② tide-proposer 真实 15.7k 字符在 budget=10000 下按技能边界排除、
  `usedChars<=10000`；③ persona 本身超预算 → 明确报错，不截断；④ 缺省 budget → `Infinity`，零排除。
- `node --test lib/pack-modules.test.js` rc=0 不回归。
- `npx openspec validate add-skill-prompt-budget --strict` rc=0。
