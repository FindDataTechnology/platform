# Design

## Context

见 proposal.md — Why。事实基线（实测）：

- `lib/story-verdict.js::evidenceFromGate`（:329）：只认 acceptance 项 id 形如 `<storyId>.<scenarioId>` 的 pass 项，映射为场景证据。
- `scripts/tide-run-backlog.mjs:578`：卡片 acceptance 原本只有 `ticks`（tasks.md 勾选）——没有点号 id，聚合器永远拿不到故事证据。
- 结果（2026-12-11 `tide blueprint list`）：4 故事 0 verified、全部 scenarios `covered=false`，原因 `evidence_missing`。
- 既有校验入口：`scripts/check-product-blueprint.mjs changes`（relation 双侧校验），扩展点是 `loadChanges` 行。

## Goals / Non-Goals

**Goals:**
- change 可声明它覆盖的蓝图场景（story.scenario + kind + 载荷）
- 派发桥接：声明合并进卡片 acceptance，id 点号格式
- 校验红线：引用不存在的故事/场景/未登记关系 → 红
- 真跑：本 change 自身产出第一条真实场景证据

**Non-Goals:**
- 不改聚合器（`evidenceFromGate` 契约不动）
- 不做 UI（面板自动吃到）
- 不重定 gate 四检

## Decisions

### D1 声明放独立 `acceptance.yaml`，不放 proposal frontmatter

**选择**：`openspec/changes/<id>/acceptance.yaml`，`scenarios: [{story, scenario, kind, ...载荷}]`。

**理由**：①frontmatter 解析器（`parseStoryFrontmatter`）刻意不依赖 js-yaml（8GB 机无 node_modules 的纪律），塞复杂嵌套会逼它长大；②独立文件有天然生命周期（归档跟着走）；③js-yaml 在 check/runner 两个消费侧都可用（它们本来就 import 它）。

**备选**：frontmatter `scenarios:` 嵌套块——被否（解析器复杂度 ↑，没有收益）。

### D2 id 形状只在生产层拼一次，聚合器零改动

**选择**：`readAcceptanceDecl` 出口就带 `id: "<story>.<scenario>"`；runner 合并进卡片时原样传。

**理由**：点号 id 是与聚合器的唯一契约；拼写只允许一处（`lib/story-evidence-decl.js`），聚合器等格式、生产层产格式，职责分开。

### D3 校验对引用严格、对 kind 载荷宽容

**选择**：story/scenario 必须存在、change 必须在故事 `links.changes` 里（三红）；`kind` 后的字段原样透传（探针自己判 kind 语义）。

**理由**：引用 dangling 是「愿望声明」；kind 语义属于 gate 探针家族（`command-succeeds` / `file-contains` / `http-status`……），本模块不复制它们的词表。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 声明与真实测试脱节（声明 command 写成不存在的文件） | 派发时 gate 的 acceptance 探针会真跑 command，不过就是 accept 红——声明者自担 |
| 多故事共享一个 change 时声明变长 | 允许任意条数；校验逐条独立性 |
| 与 `equip-proposer-product-blueprint` 的写入纪律冲突 | 无：那条改的是「怎么写蓝图」，本条改的是「change 怎么声明覆盖」 |

## Migration Plan

1. `lib/story-evidence-decl.js` + 单测（6 条）。✅
2. `scripts/tide-run-backlog.mjs` 桥接（声明→acceptance，无效不派发）。✅
3. `scripts/check-product-blueprint.mjs changes` 接入校验。✅
4. 本 change 自己的 `acceptance.yaml`（狗粮第一条）。✅
5. 派发本 change 真跑：gate acceptance 应出现 `us-stories-climb-to-verified.ac-sev-1` pass → 聚合器 covered=true。
6. 归档 + 蓝图 verified 计数 >0 的实锤。

## Open Questions

- 是否需要把「verify 岗的独立 scenario 证据」也走同一声明（当前 gate acceptance 已覆盖，先不做）。
