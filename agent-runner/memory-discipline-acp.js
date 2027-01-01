// close-acp-memory-loop D5: `MEMORY_DISCIPLINE` (shipped inside
// @finddatatechnology/yongyi-client) tells the agent that the latest notes are
// "brought along at session start". On the ACP lane that is false: the MCP
// `initialize` result carries no `instructions`, ACP has no SessionStart hook,
// and the runner injects nothing on its own — measured 2026-12-30, the discipline
// text was the only thing claiming recall happened. This overlay is appended
// AFTER that text for ACP deployments (it never edits the third-party package),
// turns the claim into an instruction, and names the real mount so the agent
// cannot invent tools that are not there.
export const ACP_MEMORY_OVERLAY = `

## 记忆（ACP 车道补充）

本会话通过 MCP 挂载了 fd-memory。可用工具以本会话实际工具列表为准（通常是 memory_recent / memory_query / memory_read_page / memory_write_page / memory_by_domain / memory_overview / memory_handoff_begin|list|accept|cancel）。

- **开场**：先看上下文中是否已有「## 岗位记忆」块（平台在首轮注入的召回摘要）。没有就主动调用 memory_recent 取最近条目——不要假设系统会自动带上，不调用就看不到历史。
- **落笔**：完成一段工作、做出判断、踩过坑，用 memory_write_page 写一条 note（写清 why 与证据路径），不要只在回复里说。
- **交接**：跨会话或跨班次用 memory_handoff_begin 登记，接手方用 memory_handoff_accept。
- 工具列表里没有上述名字，说明本部署没有挂载记忆：不要假装用过，也不要编造条目。
`;

export function acpMemoryDiscipline(base) {
  return `${base ?? ""}${ACP_MEMORY_OVERLAY}`;
}
