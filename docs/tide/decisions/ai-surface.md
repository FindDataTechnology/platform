# 决策：AI 对话面收敛为一套（2026-12-30）

状态：已定（v1，可复审）
范围：对话线程、流式渲染、tool call 轨迹、human approval、附件
约束：一个职责只允许一个运行时；不 fork；页面只引 `<ChatSurface>`，不直接引上游包。

## 现状

| 位置 | 现有实现 | 问题 |
|---|---|---|
| 壹座 `web` | `@finddatatechnology/chat-kit@0.1.3` + `fd-conversation-kit@0.1.1` | 同职责两套对话壳，样式与状态各自实现 |
| FACET `facet/web` | 无对话面 | 需要时只能再装一套 |
| 候选 | `@assistant-ui/react@0.16.0`（MIT） | 能力最全，但自带 runtime/provider 与源码复制模式 |

## 候选矩阵

| 维度 | chat-kit 0.1.3 | fd-conversation-kit 0.1.1 | @assistant-ui/react 0.16 |
|---|---|---|---|
| 许可证 | MIT（自有） | MIT（自有） | MIT |
| 与现有后端契合 | 已对接生产会话与 ACP | 部分对接，边界不清 | 需 adapter（AI SDK / LangGraph / 自定义 transport） |
| 流式渲染 | 有 | 有 | 有 |
| tool call 渲染 | 基础 | 基础 | 强（成组折叠、reasoning 折叠、生成式 UI） |
| human approval | 无标准化 | 无标准化 | 有 approval 卡与 elicitation 表单 |
| 主题 | 随 `--fc-*` | 独立变量 | shadcn 风格，需要整体改主题 |
| 引入成本 | 0（已在用） | 0（已在用） | 新增 runtime、provider、源码复制目录 |
| 迁移风险 | 低 | 中（边界不清） | 高（等于换掉整个会话栈） |
| 体积 | 未实测（待测） | 未实测 | 未实测，含 markdown/shiki 依赖 |

## 结论

- 主选：`@finddatatechnology/chat-kit` + `src/chat/contract.mjs` 契约（tool call 成组折叠、approval 单次终态）。
- 备选：`@assistant-ui/react`，仅在「需要现成 generative UI / elicitation 表单」且 chat-kit 明确做不到时启用，启用前必须补体积实测与主题桥。
- 退役：`fd-conversation-kit` 在 registry 标 `deprecated`，迁移完成后删除依赖。
- 不在生产包出现的第三套：任何新对话库一律视为候选，先登记再评审。

## 契约（已落地为可测纯逻辑）

`packages/facet-components/src/chat/contract.mjs`：

1. `groupToolCalls(parts)` — 连续 ≥2 个 tool call 折叠为一组并给摘要；单个调用保持原样。
2. `toolGroupStatus(group)` — `error > running > done > empty`，失败必显。
3. `createApproval` / `answerApproval` — approval 只有一次终态；重复点击报 `APPROVAL_ALREADY_ANSWERED`；超时转 `expired`。

渲染层（chat-kit 或未来替换件）只负责画，不允许自行发明分组与终态规则。

## 复审触发条件

- chat-kit 无法在 2 周内支持 approval 交互；
- 需要由 agent 在会话中渲染任意 React 组件（生成式 UI）；
- chat-kit 体积超过对话面 300KB gzip 预算的 60%。
