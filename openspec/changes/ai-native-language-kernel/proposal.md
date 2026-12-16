---
stories: [us-ainl-compile-time-disambiguation, us-ainl-kernel-dialect-seam]
---

## Stories

- us-ainl-compile-time-disambiguation — 歧义在编译期可判定：情态与边界口径未显式声明即红
- us-ainl-kernel-dialect-seam — 内核/方言分层：方言扩展不触碰内核，专有概念泄漏即红

# Proposal: ai-native-language-kernel — 内核规范与检查器原型（第一刀）

> 上游蓝图：`product-blueprints/ai-native-language.yaml`（2026-12-16 落盘，strict 校验 exit 0）。
> 本 change 是其中 O1（内核规范）+ O3（检查器原型）的第一刀；O2（法律方言+黄金样本集）留第二个 change。

## Why

蓝图立了「歧义在编译期被检查器红掉」的核心契约，但内核规范与检查器还不存在——
没有它们，蓝图里 4 条 story 的 acceptance 全部无从触发。调研硬结论也要求第一刀先落
「可判定性的形式定义 + 会红的检查器」，否则后续方言与样本集就是挂在纸面上的语法。

## What Changes

- 新增 `ai-native-language-kernel` 能力：内核规格语言（spec 层）——把「哪些构造必须编译期可判定」写成规范条目，覆盖：
  - 情态必须有显式构造（许可/可能/义务分开），混用报歧义并列出候选构造，不静默选一；
  - 边界口径必须显式（`bound_inclusive` / `bound_exclusive`），「以上/以下」类文本不做默认解释；
  - 内核/方言扩展点：方言构造经扩展点注册，内核禁止出现方言专有概念。
- 新增检查器原型（研究仓，非产品线）：读内核规格文本，对上述三类规则出诊断（error + 候选构造定位）；每条诊断规则带负例自证（修正后必须零错误，证明检查器不恒红）。
- **BREAKING**：无（全新能力，不触碰现有 spec 与产品线）。

## Capabilities

### New Capabilities

- `ai-native-language-kernel`: 内核规格语言与检查器——歧义判定规则（情态/边界/分层）的形式定义，以及会对真实法条红一次的诊断原型。

### Modified Capabilities

（无：不修改任何既有能力的需求。）

## Impact

- 新代码落在独立研究仓（蓝图 out_of_scope 已裁决：纯研究先行、不上产、不部署），本仓只承载 spec 与 change 台账。
- 不触碰 MCP/A2A/ACP 互操作面；不修改 tide 管线行为。
- 依赖：无新增运行时依赖；检查器原型语言待 design.md 定（候选：TypeScript 与仓内 tooling 同栈）。
