# Design: add-skill-prompt-budget

## Context

pack 注入的 persona + skills 是 agent 收到的第一段上下文，体量只增不减。实测盘上
`.facet/pack/tide-coding-roles/tide-proposer/pack.json`：6 技能 13656 chars +
persona 2089 chars = 15745 chars；盘上 SKILL.md `wc -c` 合计 22370 字节。
`grep -rn 'promptBudget\|skillBudget\|tokenBudget' lib server scripts packages` rc=1（零命中）——
没有上限、没有诊断、没有溢出可见性。`agent-runner/compose-acp.js:178-180` 对无 skillsDir 的
harness 只 `log.warn` 后继续，说明「注入面不完整」在今天是可静默发生的。

关键代码锚点：
- `lib/pack-manifest.js` — pack manifest 解析与校验入口
- `agent-runner/compose-acp.js:90-239`（`materializeAcpWorkspace`；技能落盘段约 172-227）— 技能落盘/映射，本 change 不改
- `scripts/tide-run-backlog.mjs` — 派发汇总输出点

## Goals / Non-Goals

**Goals**
- 纯函数 `budgetSkillPrompt` 以字符数为单位做确定性预算：persona 在前、技能按 manifest 顺序，
  超预算在**技能边界**停止，返回 used/excluded/overflow 可审计结构。
- pack manifest `agent.prompt_budget_chars` 可选字段，非法值硬拒，缺省 Infinity（零行为变化）。
- 派发汇总输出 `skill-prompt: used=<n> budget=<m> excluded=<names>`，超限只报告不改 exit code。

**Non-Goals**
- 不改 `compose-acp.js` 的技能落盘路径，不修「无 skillsDir 静默丢弃」（那是另一处机制缺口）。
- 不按 token 计费/不接模型上下文窗口 API——字符数是可离线复算的保守口径。
- 不自动删改技能内容、不新增 MCP 工具或 ledger schema。

## Decisions

### D1: 字符数而非 token 数
`chars` 是 manifest 已有的字段（pack.json 每个 skill 与 persona 都带 `chars`），可离线复算、
可写进单测断言；token 数依赖具体模型 tokenizer，会把纯函数变成有副作用的外部调用。
`shortcut: chars 不等于 token；若将来按模型窗口精确计量，再升级为 tokenizer 注入。`

### D2: 技能边界裁剪，不切半个技能
按 `skills[]` 顺序累加；下一个技能会越界则整个跳过并记录 `excluded`，
继续检查后续更小技能是否能放下（贪心填满），而不是「第一个越界就全停」。
persona 自身超预算直接返回错误型结果（不与技能混在一起裁）。

### D3: banner 只报告不拦截
`overflow=true` 时输出诊断行但 exit code 保持不变——预算是**可见性**机制，
不是门禁；否则现有 pack 会在装上字段当天派发失败，违反 legacy 零侵入。

### D4: 纯函数可测
`budgetSkillPrompt` 位于 `scripts/lib/skill-prompt-budget.mjs`，不读文件、不读 env、
不读进程状态；`node --test` 直接覆盖真实 pack 数值与负向对照。

## Risks

| Risk | 风险与缓解 |
|---|---|
| 字符数低估多字节中文 token 占用 | 明确写为保守口径，不冒充 token 预算；banner 标 `chars=` 而非 `tokens=` |
| 贪心填充改变技能相对顺序语义 | 保持 manifest 顺序，仅跳过越界项；`included` 数组顺序即最终注入顺序 |
| 字段被误当成硬上限导致派发失败 | D3 明确 exit code 不变；单测钉住「超限仍返回成功结构」 |
| 未来新增技能触发溢出但无人看日志 | 单测用真实 tide-proposer 数值触发 overflow，使「会触发」可复现 |

## Migration

- 现有 pack 零改动：`prompt_budget_chars` 缺省 = Infinity，注入行为完全不变。
- 需要可见性的 pack 在 `agent` 块加 `prompt_budget_chars: <正整数>`。
- 无 ledger schema / event kind / 数据库迁移。
