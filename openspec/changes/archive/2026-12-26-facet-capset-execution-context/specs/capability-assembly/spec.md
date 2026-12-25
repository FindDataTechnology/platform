## ADDED Requirements

### Requirement: 执行面聚焦上下文只含选中能力

宿主 SHALL 提供 `buildCapabilityContext`，读取 `capability-set/1` 快照并产出聚焦 system prompt：含 digest、目标、可选岗位、已装配能力清单与“只使用本次装配能力、不要假装调用未提供工具”的约束。prompt 仅内联选中 `kind:"skill"` 的正文，未选中能力正文 MUST NOT 出现；选中 `kind:"mcp"` SHALL 列清单并注明工具未提供时不要假装调用；缺失或非法快照 MUST 返回 null。

#### Scenario: 选中技能正文注入，未选中正文不出现
- **WHEN** 一个 capability-set/1 快照只选中 `demo-pack:alpha`，packs 中同时存在 alpha 与 beta 的 SKILL.md
- **THEN** `systemPrompt` 含 digest、目标、`demo-pack:alpha` 与 alpha 正文标记（frontmatter 已去除），不含 beta 正文标记或 `demo-pack:beta`；`mounted.skills` 仅一条且 `injected:true`、`truncated:false`

### Requirement: 上下文内联、预算与降级

packs 目录解析顺序 MUST 为显式参数 > `FACET_PACKS_DIR` > `<cwd>/packs` > 仓库相对 `packs`；技能正文 SHALL 从 `packs/<pack>/skills/<ref>/SKILL.md` 或 manifest `skills[].content` 读取并去 frontmatter，pack/ref 段 MUST 拒绝路径穿越。技能正文总预算 SHALL 默认 32,000 字；缺 packs、正文不存在或超预算 MUST 以明确占位说明降级而不抛错。`mounted` 摘要 MUST 只含元数据（digest/selected/注入状态/缺失/截断/MCP/字数），不含正文。

#### Scenario: 缺失 packs、超预算与 MCP 的诚实降级
- **WHEN** packs 目录不存在、技能正文超过 `budgetChars`、或快照仅选中 MCP 能力
- **THEN** 缺 packs 时 prompt 仍列已选能力并注明正文不可得、`mounted.missingSkills` 记录原因；超预算时 `mounted.usedChars <= budgetChars` 且标记截断/预算耗尽；MCP 能力进入 `mounted.mcp` 且 prompt 含“不要假装调用”说明

### Requirement: 工作会话按 harness 通道注入上下文

`openWorkHarnessSession` SHALL 在 `openAcpSession` 之前按 `task.card.capabilitySet` 构建上下文并传 `systemPrompt`：`claude`/`acp` 走 ACP systemPrompt meta；忽略该 meta 的 harness（如 `doubao`）MUST 由宿主返回同文 `promptPrefix`。无 `capabilitySet` 或 `FACET_WORK_CAPSET_CONTEXT=0` 时 MUST 不注入，ACP 入参保持旧形状。

#### Scenario: doubao 与 claude 通道差异及关闭开关
- **WHEN** 带 proposer 快照的工作卡分别在 `doubao` 与 `claude` 下打开会话，以及无快照或 `FACET_WORK_CAPSET_CONTEXT=0` 时打开会话
- **THEN** doubao 与 claude 的 `systemPrompt` 都含 digest、已选 3 条 guide 与执行约束，`capabilityContext.skills` 3 条均 `injected:true`；doubao 返回同文 `promptPrefix`，claude 不返回；无快照或开关关闭时入参无 `systemPrompt`、返回无 `promptPrefix`/`capabilityContext`

### Requirement: 执行器应用 promptPrefix 并留痕能力上下文摘要

`createSessionHarnessExecutor` SHALL 在 `openSession` 返回 `promptPrefix` 时把 `turn` 的用户 prompt 设为 `<promptPrefix>\n\n---\n\n<prompt>`，并把紧凑 `capabilityContext` 摘要写入 evidence 的 `evidence.capabilityContext` 与 `facts.capabilityContext`。没有 `promptPrefix` 或 `capabilityContext` 时 records MUST 保持旧形状。

#### Scenario: 执行器拼接 promptPrefix 并把挂载摘要写入 evidence
- **WHEN** `openSession` 返回带 `promptPrefix` 与 `capabilityContext` 的会话包装，且卡经 work engine tick 结算
- **THEN** `session.turn` 收到 `<promptPrefix>\n\n---\n\n<prompt>`；evidence 记录的 `evidence.capabilityContext` 与 `facts.capabilityContext` 均含同一摘要（digest/selected/skills/mcp/usedChars 等）；legacy 无这些字段时记录不含 `capabilityContext`