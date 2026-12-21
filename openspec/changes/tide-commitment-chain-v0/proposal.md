---
lane: deep
stories: [us-tide-verify-evidence-not-verdict, us-tide-steward-three-rows, us-tide-evidence-per-change]
---

## Stories

- us-tide-verify-evidence-not-verdict — 验证岗产证据，verdict 由确定性 gate 给
- us-tide-steward-three-rows — 合并只认 implement/review/verify 三行齐备
- us-tide-evidence-per-change — 每张卡的证据按 change 组织、可被合并门读到

# Proposal: tide-commitment-chain-v0 — 先定一等公民：Spec / Change / VerifyCondition / Evidence / Decision 与五者的领域语言

## Why（2026-12-21 用户：「evidence 和 decision 还有 verify 的条件都不是一等公民，这是一种设计缺陷」）

- 用户 2026-12-21 的判定：Tide 现在只有 `spec`、`change` 是一等公民；`verify-condition`、`evidence`、`decision` 只是挂在 change 下的字段、笔记与事件，不是独立、可引用、可流转、可审计的实体。新系统的设计顺序应是 **一等公民 → 系统目标 → 领域语言 → 长期维护策略**，其余流程、岗位、Harness 都是这套模型上的执行层。
- 现状：三种原型都已有实形，但都没有独立身份（实测锚点）：
  - 判定标准：`openspec/changes/<change>/acceptance.yaml` 的 `{story, scenario, kind, target}`（例：`openspec/changes/tide-subscribe-archive-notes-tests/acceptance.yaml`）——内联在单个 change，无全局 ID、不能跨 change 复用、无过期概念；
  - 证据：`openspec/changes/<change>/notes/verify-<ts>.md` + `task_events.task.gate`（例：`.../notes/verify-1797803410850.md` 的 verdict / checks / reproduce）——只是文本笔记，不能被裁决按 ID 引用；
  - 裁决：`tide admit --change <id>` 的 missing 判定 + merge admission 事件——不留独立 ID，不能撤销，不能说明它依据了哪几条证据。
- 后果：同一条 CI 证据不能显式被多个 change 引用；「谁在什么时候依据哪些证据批准了什么」只能翻聊天与临时日志；下一步竖切片与 Meta 规范没有共同词表可引。
- **benchmark**：frontier = 形式化验证的「独立证明内核判真」+ SLSA/in-toto 的「可追溯 provenance / attestation」+ OpenSpec 的「规范即一等资产」；gap = Tide 有规范与 gate，但标准 / 证据 / 裁决无 ID、无关系断言、不能机检；lead_criterion = 对任意 change 一条命令答出 `Spec→VerifyCondition→Evidence→Decision→Change` 五段链与缺环（0 手工翻档），缺链不得 landed（先影子读数，后硬闸）。
- **为什么现在**：下一步竖切片（拿一条真实 change 跑通承诺链）与 Meta Team 的元规范都要引用同一套词；词不先冻结，后面每一张卡都会各写一套。
- **非目标**：不改既有台账状态机、不做 UI / 平台、不做通用 BPM、不要求全领域形式化；v0 先冻结词表、关系断言与维护策略，并把判定落成只读影子读数。

## What Changes

1. **冻结声明 v0（`tide-commitment/v0`）**：五类一等公民的 ID 形态、生产 / 签发主体、生命周期、不可变字段与失效方式（见 design.md「声明 v0」与 `specs/commitment-chain/spec.md`）。
2. **领域语言 A1–A12**：归属 / 可判定 / 单点绑定 / 事实只追加 / 裁决引用 / 新鲜度 / 唯一放行 / 撤销不删史 / 证据共享 / 三值判定 / 拒因分类 / legacy 不伪造——每条给可机器判定的判据与违规编号。
3. **维护策略**：`tide-commitment/v0` 版本号规则（v0.x 加字段、v1.0 改断言）、ID 永不复用、Evidence 只追加不删、旧字段至少保留 1 个 minor 兼容期。
4. **机读与影子读数（只读、不阻断）**：`lib/commitment-chain.js` 导出 `SCHEMA` / `lintChain()` / `missingLinks()`（A1–A12 全部机器判）；`scripts/tide-commitment-chain.mjs --file <chain.json> --json` 答出五段链、缺环与违规，`ok=true` exit 0，否则 exit 1。**v0 不读取也不写台账，不改任何现有流程。**
5. **不动既有契约**：`tide-verified-completion`、`tide admit`、`tide-regate` 的判据原样保留；硬闸（缺链不得 landed）留到下一竖切片 change。

## Capabilities

### New Capabilities
- `commitment-chain`: 可验证承诺链的五类一等公民、关系断言 A1–A12、链文档机读形状与只读机检契约。

### Modified Capabilities
- 无

## Impact

- 新增：`openspec/changes/tide-commitment-chain-v0/`（本 change）、`lib/commitment-chain.js`、`lib/commitment-chain.test.mjs`、`scripts/tide-commitment-chain.mjs`、`scripts/test-tide-commitment-chain.mjs`；归档后生成 `openspec/specs/commitment-chain/spec.md`。
- 不改：PG 台账 schema、`tide-regate` / `tide admit` / worker 派发路径、现有 change 目录与笔记。
- 迁移风险：旧 `acceptance.yaml` / notes 形态不统一 → v0 不把它们当 Evidence（无 `ev:` ID 就记 `legacy-missing`，不补造）；回滚 = 删除本 change 新增文件即可，零存量数据变更。