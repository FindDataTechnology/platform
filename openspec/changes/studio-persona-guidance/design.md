# Design

## Context

- `web/src/components/studio/AgentBucketsEditor.tsx`「角色」卡（Bucket 1 · persona）：ID 与显示名用 `<Field label={t("studio.agent.id|name")}>` 包裹；紧随其后的 persona `<Textarea rows={6}>`（约第 139 行）**无 Field 包裹、无 placeholder**——裸空框。
- `studio.agent` i18n 现有仅 `id` / `name` 两键。
- 「AI 起草」的服务端 prompt（`server/routes/studio-draft.js` agent-doc）已写明纪律：「persona 用第二人称写清楚角色与边界」——手动路径应复用同一期望。
- 该组件被 `AgentStudioPage` 在 facet 与壹座两个宿主共用（`@` 别名），改一处两宿主同受益。
- i18n parity 门：五语 must 同补，否则发布/CI 红。

## Goals / Non-Goals

**Goals:**
- persona 字段有 Field 标签 + placeholder + 一行 hint，文案与 AI-draft 纪律一致。
- 五语齐全。
- 零行为变化（仍写 `agents[].persona`）。

**Non-Goals:**
- 不改存储/校验/铸造；不做 AI 起草逻辑；不做结构化 persona 编辑器。

## Decisions

### D1. 复用 `<Field>` 包裹 + Textarea 加 placeholder + 一行 hint

把 persona `<Textarea>` 包进 `<Field label={t("studio.agent.persona")}>`，Textarea 加 `placeholder={t("studio.agent.personaPlaceholder")}`，Field 下加一行 `<p className="text-[11px] text-muted-foreground">{t("studio.agent.personaHint")}</p>`。与 ID/名称字段同一视觉范式（既有 `<Field>` 组件，不新造）。

### D2. 文案与 AI-draft 纪律对齐

- label（zh）：「角色设定」
- placeholder（zh）：「用第二人称写清：你是谁、为谁做什么、边界在哪」
- hint（zh）：「例：你是耐心的合同审阅助手，只就用户提供的条款发言，不确定时明说。」
（en/ja/es/fr 同义；简短、不重复 AI 起草那段的整句。）

### D3. i18n 键命名

`studio.agent.persona` / `studio.agent.personaPlaceholder` / `studio.agent.personaHint`，五语 common.json 的 `studio.agent` 块各补三条。

## Risks / Trade-offs

- [无人使用的字段加噪音] → persona 是核心字段、确有空白问题；引导≤1 行，不喧宾夺主。
- [五语翻译偏差] → 用简短、直译的文案；en 由主轨意译，ja/es/fr 对照 en。

## Migration Plan

- 纯前端 + i18n，无数据/无 schema/无后端。回滚=还原组件三处 + 删键。

## Open Questions

- 无。