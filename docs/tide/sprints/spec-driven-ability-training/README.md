# ability-training · Spec-Driven 基线文档

本目录是模型训练方向（ability 训练数据 → 就绪门禁 → 可消费训练包 → 训练/评估闭环）的
Tide `spec-driven` 开发模式基线。选它不是把方向做重，而是因为这个方向同时有：

- 跨仓的长期契约（`zhiyantai-internal` 侧导出/门禁/打包，`paas-tide` 侧消费与训练闭环）；
- 快速迭代中的能力定义（版本会 split/merge/rename，不能冻结成一次性规格）；
- 大量需要可复跑验收的数据边界（split 泄漏、截断保全、缺失观测、门禁 blocked）。

`spec-driven` 的「规格是唯一事实源，先写规格与设计约束，再按规格实现并验证一致性」正好让
每次改动先落到可审查的 `spec` 对象，再由 `change-summary` 给出证据与残余风险。

## 基线文件

- 产品蓝图：`product-blueprints/ability-training.yaml`
  - 5 条 `status: draft` 故事：`us-ability-training-lineage`、`us-ability-training-export`、
    `us-ability-training-readiness`、`us-ability-training-agentic-projection`、
    `us-ability-training-loop`（最后一条为规划中的训练/评估闭环）。
- 模式必选规格对象：`docs/tide/sprints/spec-driven-ability-training/ability-training-foundation-spec/instance.json`
  - 模板 pin：`doc-spec-driven-spec@1.0.0`。
- 模式必选变更摘要对象：`docs/tide/sprints/spec-driven-ability-training/ability-training-foundation-change-summary/instance.json`
  - 模板 pin：`doc-change-summary@1.0.0`。

上游已实现的 v16–v24 证据在 `zhiyantai-internal` 的 `docs/bench-observation-dogfood.md` §25–§48；
本目录不复制实现细节，只固定 Tide 侧的长期规格、边界与迭代入口。

## 持续迭代流程（Spec-Driven）

1. 从 `product-blueprints/ability-training.yaml` 选一条故事或确认其验收场景。
2. 新建 change，**先更新规格对象**：补/改 `REQ-*` 需求、接口契约与可执行验证命令（specify），
   再把设计映射到模块与数据流（design）。设计发现缺口时先改规格。
3. 按规格实现并验证（implement / verify）；涉及上游训练数据能力时，在 `zhiyantai-internal`
   侧跑真实测试与 live 校验，保留真实输出，不伪造 pass。
4. land 时补全 `change-summary` 对象（`doc-change-summary@1.0.0`），并做双侧登记：
   `openspec/changes/<change>/proposal.md` 的 frontmatter + `## Stories`，以及蓝图对应故事的
   `links.changes`。故事 `status: verified` **只能**由 Tide gate/verdict 按不过期证据判定，不手改。
5. 运行机检：
   - `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
   - `openspec validate <change> --strict`
   - 用 `lib/development-doc-objects.js` 的 `validateObjectDocument` 校验两个对象实例
   - `node facet/cli/facet.js mode explain spec-driven --strict --repo .`
6. 需要持续并行推进时，创建绑定本蓝图的 Workstream：
   - `node facet/cli/facet.js workstream create --id ability-training --mode spec-driven --repo . --blueprint ability-training`
   - `node facet/cli/facet.js workstream tick --id ability-training`

## 边界提醒

- 训练/评估闭环（`us-ability-training-loop`）目前是规划故事，不宣称已实现。
- 不强制 ability 与 spawn 一一绑定；不可变版本 + append-only 谱系 + spawn 挂载快照保证可追溯。
- 缺失的 token/cost/latency 保持 `null`，不估算、不把积分换算成 token；门禁只按显式策略裁决。
