# Proposal: bind-decision-verdict-ref-and-turn-artifacts

## Why

`bind-fleet-turn-to-bench-verdict` 把「回合即判定主语」这条脊柱立了起来：`turn_claims.turn_ref`
是唯一主语，运行时在回合收尾回写 run 到知验台，`bench_run_id` 记在存活行上。其中**两条要求
没有实现**，随该 change 归档会把「规格声称、实现不存在的行能否」写进主 spec：

1. **产出引用挂在回合上**：回写链路的 `artifactRefs` 参数一路都在（`lib/bench-turn-writeback.js`
   接受并在 `buildWritebackArgs` 里透传），但**回合侧没有任何生产者**——没有任何地方在回合收尾时
   知道「本轮产出了哪几份交付物」。`member_turn_events` 也没有这一列。所以这条要求今天无行为可指。
2. **拍板行携带判定引用而非自由文本**：`decision_items.ruling_evidence` 列存在，但写入点唯一且是
   自由文本（`server/routes/fleets.js:2876`，`evidence.slice(0, 2000)` 直接落库），读面按字符串
   切片展示（`server/fleet-delegation-digest.js:100`）。没有「结论标识 + 尺子 digest + 结局」的可解析
   形状，也没有把 verdict 引用写进拍板行的路径。

这两条都**改拍板/产出语义，不是补一条读面**，需要单独设计与验收，不塞进已经通电的脊柱 change。

## What Changes

- **拍板行判定引用结构化**：`decision_items.ruling_evidence` 增加可解析形状（结论标识、尺子 digest、
  结局），保留自由文本作为人工裁定的说明字段；写入点从「只能写文本」扩成「可写判定引用 + 文本」。
  人直接裁定且无评测结论时，行里记明「无判定引用」，不读成判定失败。
- **回合产出引用**：在回合收尾时时序上，把「本轮产出了哪些交付物」记到该 `turn_ref` 上；
  回写链路已有的 `artifactRefs` 参数获得生产者。没有产出引用的回合读作「本轮没有产出引用」。
- **读面**：拍板回溯读面能解析出结论标识与尺子 digest 并回读该结论；delegation digest 等既有
  字符串消费方兼容新形状（有结构化则优先，无则退回文本）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `fleet-turn-verdict-binding`: 补全原 change 中未实现的「拍板行携带判定引用而非自由文本」与
  「产出引用挂在回合上」两条要求（原 delta 已在 `bind-fleet-turn-to-bench-verdict` 中定义，
  本 change 承接其实现与验收）。

## Impact

- **代码（paas）**：`server/routes/fleets.js`（`transitionDecision` 的 `ruling_evidence` 写入点
  从自由文本扩成结构化）、`server/routes/fleets-db.js`（`ruling_evidence` 读面解析；若加
  `member_turn_events.artifact_refs` 则同处）、`lib/bench-turn-writeback.js`（`artifactRefs`
  的最终生产者接入开关）、`server/fleet-delegation-digest.js`（兼容结构化与文本两种来源）。
- **数据库（paas，SQLite，additive）**：`decision_items.ruling_evidence` 已存在（TEXT），
  本次只改**约定**不改列类型；若引入 `member_turn_events.artifact_refs TEXT` 为 nullable 新增列，
  存量行 null 读作「本轮没有产出引用」，不回填、不迁移。
- **既有行为**：无评测结论的人工拍板行为不变（自由文本照旧写入 `ruling_evidence` 文本字段），
  只是多了一条可选的结构化引用路径。
- **依赖**：`bind-fleet-turn-to-bench-verdict` 的脊柱（`turn_claims.turn_ref`、
  `lib/bench-ops-client.js` 的 verdict 身份字段）已就位；law-bench 写路由
  `bind-verdict-write-to-domain-admission` 已归档可用。
- **验收**：一条拍板项依据评测结论裁为通过 → 该行可解析出 `verdict_run_id` 与 `ruler_digest`
  并回读到那条结论；一条人直接裁定的拍板项 → 记明「无判定引用」；一轮产出两份交付物的回合 →
  两条引用挂同一 `turn_ref` 且可独立取到；无产出的回合 → 读作「无产出引用」而非失败。
- **非目标**：不改判定回写通道本身（已通电）、不重算 `runner_ref` 派生、不改既有 verdict 写面。
