---
stories: [us-capset-exec-context]
lane: deep
---

# Proposal: facet-capset-execution-context — 让执行会话真正按能力集聚焦上下文

## Stories

- us-capset-exec-context

## Why（补上「装配快照只记账、不约束执行上下文」的断点）

前序 change 已让 `capability-set/1` 快照随工作卡声明、结算与归因，但真实 harness 会话启动时只收到
`card.input.prompt`：`openWorkHarnessSession` 没有读取 `card.capabilitySet`，选中技能的正文、目标约束与
未选中不注入规则都没有进入 prompt。也就是说，装配结果目前只是可审计元数据，执行模型仍然面对默认全局技能/MCP，
「按目标装配能力集（保持上下文专注）」没有到执行面。

## What Changes

1. **宿主能力上下文构造器（`lib/capability-context.js`）**
   - `buildCapabilityContext({capabilitySet, packsDir, env, cwd, budgetChars})`：
     - 读取 `capability-set/1` 快照，产出聚焦 system prompt：digest / 目标 / 岗位 / 已装配能力清单与
       “只把列出的能力当作本次已装配能力；不要假装调用未提供的工具”约束；
     - 仅内联**选中** `kind:"skill"` 的能力正文（从 `packs/<pack>/skills/<ref>/SKILL.md` 或 manifest 内联 content 读取，
       去 frontmatter，默认预算 32,000 字）；未选中的技能正文绝不进入 prompt；
     - 缺 packs 目录/技能正文不存在/超预算时用明确占位说明降级（不抛错、不假装读过）；
     - 选中的 `kind:"mcp"` 能力诚实列出清单并注明“工具未提供时不要假装调用”；
     - 返回 `mounted` 摘要（digest/selected/skills 注入状态/mcp/缺失/截断/字数），不含正文，可安全写入 evidence。
   - packs 目录解析：显式 `packsDir` > `FACET_PACKS_DIR` > `<cwd>/packs` > 仓库相对 `packs`；pack/ref 段做安全校验。
2. **工作会话注入（`facet/cli/work-session.mjs`）**
   - `openWorkHarnessSession` 在 `openAcpSession` 之前按 `task.card.capabilitySet` 构建上下文，并把 `systemPrompt`
     传给 ACP 会话；`claude`/`acp` 走 ACP systemPrompt meta；`doubao` 等忽略 ACP meta 的 harness 额外返回
     `promptPrefix`，由执行器拼到用户 prompt 前；
   - 无 `capabilitySet` 或 `FACET_WORK_CAPSET_CONTEXT=0` 时不开上下文，ACP 调用与旧路径一致。
3. **执行器与结算留痕（`packages/facet-kernel/src/work.js`）**
   - `createSessionHarnessExecutor` 消费 `openSession` 返回的 `promptPrefix` 与 `capabilityContext`：
     有 `promptPrefix` 时 `turn` 收到 `<promptPrefix>\n\n---\n\n<prompt>`；把紧凑 `capabilityContext` 写入
     evidence 的 `evidence.capabilityContext` 与 `facts.capabilityContext`；两者都没有时 records 保持旧形状。
4. **文档与测试**
   - `docs/facet-work-nodes.md` 记录执行面能力集上下文行为与 `FACET_WORK_CAPSET_CONTEXT=0` 开关；
   - 新增 `lib/capability-context.test.mjs` 与 `test/facet-work-capset-context.test.mjs`，覆盖选中注入/未选中排除/
     预算截断/缺 packs 降级/MCP 清单/claude 与 doubao 通道差异/无快照旧行为/kernel evidence 留痕。

## Out of scope

- 不自动接入 MCP 端点（工作节点无 registry endpoint/token 解析面；本轮诚实列清单，不伪造工具可用）；
- 不硬性屏蔽 harness 自带全局插件（通过 systemPrompt 约束 + 只注入选中正文实现聚焦）；
- 不改变能力装配、修订账本与自迭代 tick 的既有规则。

## 判据

- 真实 `packs` + proposer 快照构建上下文：selected 3 条全部注入正文且未选中的技能正文不出现；
- 测试与回归全绿；`openspec validate capability-assembly --type spec --strict` 与蓝图 strict 通过。