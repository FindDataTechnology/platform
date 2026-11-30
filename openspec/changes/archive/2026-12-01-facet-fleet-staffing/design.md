# Design

## Context

- 现状（`facet-fleet-iteration-depth` 已上产）：`fleet_members` 有 `ref`/`source_removed`/`cadence`/`kpi_slots`/`harness`/`parent_id`/`sort_key`；`fleet_edges` 有 `kind/from_ref/to_ref/sort_key`。`createMember`/`createEdge`/`updateMember` 已导出；`updateMember` 的 `PLAIN` 已含 `title/parentId/harness`。facet 管理面只能改 cadence/kpiSlots/harness，**不能增删岗、不能改 title/parent、不能编辑边**。
- `mergeStructure` 按 ref 对齐：old 有 ref、new 无 → 标 `sourceRemoved`。它**不区分**「源来的岗」与「owner 手动加的岗」——若 owner 岗带 ref（或将来带 ref 而被源丢弃），会被误标。
- 契约 `facet-fleet-plane`「谦面只组织，不执行」的 scope 已含「岗位与节奏的编辑」——编队在范围内。
- 壹座（运行域）有完整 CRUD（POST/PATCH/DELETE members、swap、pause/resume、边），但 facet 是独立存储、独立进程，**不共享**；本变更只补 facet 自己的编队能力，不镜像壹座。

## Goals / Non-Goals

**Goals:**
- owner 可在谦面增删岗、改名、调序、设 parent。
- owner 可增删 handoff/dispatch 边；不可表达类如实降级。
- 来源区分：owner 岗在 merge 中永久保留、不被误标/误删。

**Non-Goals:**
- 不反写 studio 文档（实例本地编队）。
- 不做 trigger/fanout/event 编辑。
- 不做结构化编辑器、不碰跨域决策。

## Decisions

### D1. `fleet_members.origin`：来源区分的锚

幂等加 `origin TEXT DEFAULT 'source'`（`source` | `owner`）。含义：该岗位是「来自源 pack 模板」还是「owner 在谦面手动新增」。
- `landFleet`/`buildStructure` 落库源模板岗 → `origin='source'`。
- 新增岗接口（POST /members）→ `origin='owner'`。
- 旧行默认 `'source'`（历史岗都来自源或早期无区分；保守当源岗处理，下次 merge 按 ref 对齐）。

### D2. merge 认 origin：owner 岗永久保留

`mergeStructure` 增加：凡 `origin === 'owner'` 的 old 岗，**不进入「源已移除」判定**，原样保留（连同其 cadence/kpiSlots/harness/title/parent）。即 owner 岗对 merge 不可见（merge 只对齐源岗）。引用了 owner 岗的边按其端点存在性保留。

备选（否决）：给 owner 岗也分配 ref 参与对齐——语义错（它们本就不属于任何源版本）。

### D3. 新增/删除岗的接口与幂等

- `POST /api/fleets/:id/members` body `{title, cadence?, kpiSlots?, harness?, parentId?}` → 新建 `origin='owner'` 岗，sortKey 追加到末尾。
- `DELETE /api/fleets/:id/members/:mid` → 删该岗 row + 删除所有引用它的边（from 或 to 是该 member id）。**不做软删**：owner 主动删除是真实删除（与「源移除」的保留语义不同：那是 merge 的保守，不是 owner 意图）。
- 权限：复用 `ownFleet`（401/404/`origin=platform` 409）；校验 parentId 指向本舰队现存岗。

### D4. 边编辑：可表达集 + 降级

- `POST /api/fleets/:id/edges` body `{kind, from, to}`：`kind ∈ {handoff, dispatch}`；`from/to` 必须是本舰队现存 member id；否则 400 指名。
- `DELETE /api/fleets/:id/edges/:eid` → 删该边。
- `kind ∈ {trigger, fanout, event}`：接口 **400** 拒绝，detail 写明「此类编排依赖 cron/外部源，需在平台（运行域）配置」；UI 不渲染这些类的添加入口、并在边卡脚注说明。

复用 `server/fleet-orchestration.js::EDGE_KINDS` 判断全集，facet 可表达集在 route 层声明为常量 `FACET_EDGE_KINDS = ["handoff","dispatch"]`。

### D5. UI：成员卡与边卡

- 成员卡：顶部「+ 新增岗位」（标题输入 → POST）；每行「编辑」（扩为含 title/parent 选择器）、「上移/下移」（换 sortKey）、「删除」（confirm）；`origin=owner` 岗显示「本地」小徽标以与源岗区分。
- 边卡：从只读升为可编——「+ 添加边」（选 kind∈可表达集 + from/to 两个现存岗）→ POST；每条边「删除」；脚注：「trigger / fanout / event 类编排需在平台配置」。
- 所有写沿用既有 `busy`/错误就地提示、`loadDetail` 刷新。

## Risks / Trade-offs

- [删源岗后重铸又把该 ref 带回来] → merge 会把它作为「新增」重新加回（那是源的真实状态）；这是正确的——owner 删的是本地实例，源仍在声明它。需在 UX 上接受：删源岗是"本地不要"，重铸可能复活，属预期。
- [边端点悬空] → 删岗时级联删边（D3）；加边时校验端点存在（D4）；listEdges 理论上不会出现悬空。
- [origin 迁移] → 旧行 default 'source'；无需回填脚本。
- [owner 岗与源岗同名混淆] → 不按名对齐，只按 ref（源岗有 ref，owner 岗无 ref/origin=owner）；同名可共存。

## Migration Plan

- 幂等加列 `fleet_members.origin TEXT DEFAULT 'source'`（PRAGMA 判缺后 ALTER）；旧行自动取默认。
- 回滚：新接口不去调用即等价旧行为；列可空不影响旧读。

## Open Questions

- 无。