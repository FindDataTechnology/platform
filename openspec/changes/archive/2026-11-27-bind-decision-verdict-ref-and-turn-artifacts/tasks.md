# Tasks — bind-decision-verdict-ref-and-turn-artifacts

> 承接 `bind-fleet-turn-to-bench-verdict` 归档时摘出的两条未实现要求（产出引用、结构化拍板引用）。
> 脊柱已通电：`turn_claims.turn_ref` 是唯一主语、运行时回合收尾回写 run、`bench_run_id` 记在存活行上。
> 本 change 只补这两条，不动已通电的回写通道。

## 1. 拍板行判定引用结构化（P0）

- [x] 1.1 `server/routes/fleets.js:2876` 附近的裁定写入点：`ruling_evidence` 从「只接受字符串」
      扩成可接受结构化判定引用（结论标识 + 尺子 digest + 结局）+ 可选说明文本。
      **验证**：裁定请求带 `verdictRef` 时该列存可解析 JSON；不带宽时存原文本、行为逐字节不变。
- [x] 1.2 `server/routes/fleets-db.js` 读面：`ruling_evidence` 解析成 `{verdictRef|null, text|null}`；
      存量纯文本行读成 `{verdictRef:null, text:"..."}`。
      **验证**：旧行（纯文本）与新行（结构化）在同一读面都能取出，且不把旧行读成「无依据」。
- [x] 1.3 `server/fleet-delegation-digest.js:100`：优先用结构化依据里的结论标识，无则退回文本切片。
      **验证**：结构化行输出含结论标识；纯文本行输出与改动前一致。

## 2. 人拍板无判定的诚实形状（P0）

- [x] 2.1 人工直接裁定且无任何评测结论时，行里记明「无判定引用」，MUST NOT 读成判定失败或空依据。
      **验证**：一条无 verdict 的人工裁定，读面字段显式区分「无判定引用」与「有判定引用但未落」。

## 3. 回合产出引用（P1）

- [x] 3.1 回合收尾时序上产出「本轮产出了哪些交付物」的来源：确定由谁、在何时把 `artifactRefs`
      送进 `lib/bench-turn-writeback.js`（已有透传参数，缺生产者）。
      **验证**：一轮回合结束后，若该轮确产出交付物，`artifactRefs` 非空且挂在该 `turn_ref` 上。
- [x] 3.2 如需落库，`server/routes/fleets-db.js` 给 `member_turn_events` 加 `artifact_refs TEXT`
      （nullable，PRAGMA 守卫 ALTER）。**先确认读面确实需要这一列**；若 run 台账侧已足够，则不引入。
      **验证**：存量行读作「本轮没有产出引用」，返回形状不为错误。
      *落点调整：spec「产出引用 MUST NOT 写入只追加的执行结果表」——故不改 `member_turn_events`，
      改落 `turn_claims.artifact_refs`（可变字段的家，与 `bench_run_id` 同纪律）；读面在
      `GET /:id/runs/:runId` 按 `turn_id` 取 claim 的 `artifact_refs` 并发 `artifactRefsState`。*
- [x] 3.3 没有产出引用的回合读作「本轮没有产出引用」，MUST NOT 读成「产出为空集以外的任何东西」。
      **验证**：零产出回合的读面显式是「无产出引用」，与「取不到」可区分。

## 5. 观测读面（P2，从 bind-fleet-turn 转出）

> 本段按任务自身指令**有意留待**（「先等第一次真判定发出再建」）：今日无 channel=verdict
> 判定可聚合（舰队从未声明 rubric），读面建出来只会呈现空态。留作真数据到位后的承接项。
> 两条标 `[~]`（持续挂账，父 change 同纪律），不是遗漏、也非「能做没做」。

- [~] 5.1 按承载者的 `verdict_state` 分布读面 —— 今日无 channel=verdict 判定可聚合（舰队从未声明 rubric），
      读面建出来只会呈现空态；**先等第一次真判定发出再建**，否则是空转。
- [~] 5.2 `dropped` 非零时给可查原因 —— 工具回执已给中文原因（`server/bench-ops-mcp.js`），
      聚合读面未做；同 5.1，随真数据一起做。

## 6. 验收闸（每条必须能在构造出缺陷时判红）

- [x] 6.1 拍板回溯：一条依据评测结论裁为通过的拍板项，读面能解析出结论标识与尺子 digest 并回读该结论。
- [x] 6.2 人裁定：一条无评测结论的人工裁定，读面记明「无判定引用」，不读成失败。
- [x] 6.3 一轮多产物：一轮产出两份交付物的回合，两条引用挂同一 `turn_ref` 且可独立取到。
- [x] 6.4 零产出：无产出引用的回合读作「无产出引用」，与「取不到」可区分。
- [x] 6.5 旧行零变化：纯文本 `ruling_evidence` 的存量行读面与改动前逐字节一致。
- [x] 6.6 `openspec validate bind-decision-verdict-ref-and-turn-artifacts --strict` 全绿。

> 6.1–6.5 由 `scripts/test-ruling-evidence-and-turn-artifacts.mjs` 钉住（每条带负例自证）。

## Workflow follow-up

- 归档前跑 `openspec validate --strict`；delta 是 MODIFIED（`fleet-turn-verdict-binding`），
  合并时保留主 spec 中已归档的其余 requirement 与 scenario。
