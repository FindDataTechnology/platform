# Proposal

## Why

构建智能体的质量几乎全压在 **persona（角色设定）** 这一个字段上——它决定 agent 是谁、为谁做什么、边界在哪。但在 Studio 三栏构建器的「角色」卡里，ID 与「显示名」都有 `<Field label>` 标签，唯独 persona 是紧挨着的**一个 6 行裸空 `<Textarea>`**：没有标签、没有 placeholder、没有任何提示（`AgentBucketsEditor.tsx` 第 139 行）。

讽刺的是，「AI 起草」的 prompt **内部**明确知道该怎么写（"persona 用第二人称写清楚角色与边界"），但**手动构建路径**把这条纪律完全藏起来了。一个不走 AI 起草、自己填 persona 的用户，面对一个无名空框，只能猜——写出来的 persona 质量直接决定铸出来的 agent 好不好用。

这是构建面上唯一实证的真空白：一处、纯前端、零契约风险，却卡在产出质量最关键的那一栏。

## What Changes

- **persona 字段补可见引导**（`AgentBucketsEditor.tsx`，角色卡）：
  - 加一行 `Field` 标签（「角色设定 / persona」）；
  - 给 Textarea 加 placeholder（第二人称写清：你是谁、为谁做什么、边界在哪）；
  - 标签下加一行 ≤1 行的辅助说明（复述 AI-draft 已有的纪律，不新造措辞）。
- **i18n 五语补齐**新增的 label / placeholder / hint 三条串（zh 主轨 + en/ja/es/fr 副轨，保 parity）。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `agent-builder-workspace`: 补一条「角色卡的关键字段 SHALL 有可见标签与填写引导，MUST NOT 以无标签空框呈现」——使「构建一个 agent」在手动路径上也有最低引导，persona 不再裸奔。

## Impact

- **代码**：`web/src/components/studio/AgentBucketsEditor.tsx`（persona `Textarea` 包进 `Field`，加 placeholder + hint）；`web/src/locales/{zh-CN,en,ja,es,fr}/common.json`（`studio.agent.persona*` 三条键 ×5）。
- **i18n parity**：五种语言同补，避免 en 覆盖缺口（发布/CI 有 parity 门）。
- **不做**（非目标）：不改 persona 的存储/校验/铸造链路（纯展示引导）；不做 AI 起草逻辑（已有）；不做结构化 persona 编辑器。
- **验收（真浏览器）**：Studio 打开任一 agent 文档 →「角色」卡 persona 字段显示标签「角色设定」+ 占位提示 + 一行写作说明；输入照旧落到 `agents[].persona`；AI 起草采用后文本仍正确落入该框；五语切换文案齐全。
