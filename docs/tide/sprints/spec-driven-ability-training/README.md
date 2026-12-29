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
  - 6 条已有证据覆盖的 `status: draft` 故事：`us-ability-training-lineage`、`us-ability-training-export`、
    `us-ability-training-readiness`、`us-ability-training-agentic-projection`、
    `us-ability-training-package-integrity`、`us-ability-training-loop`。
  - v4 登记 3 条故事；其中 `us-ability-training-heldout-eval` 已由 v6 的
    `ability-training-heldout-eval-evidence` 接住（上游 v29 的 `export-eval-set` / `validate-eval-set`），
    其余 2 条仍等待 Tide Sprint：
    `us-ability-training-eval-runner`（外部 evaluator 执行契约与 eval_run 证据）、
    `us-ability-training-adapter-provenance`（base model/tokenizer/PEFT 格式与 adapter_manifest 校验）。
  - v5 再纳入 5 条软件可控的后续迭代故事（同样等待 Tide Sprint）：
    `us-ability-training-production-readiness`（production 规模/逐 ability/outcome 标签覆盖准入）、
    `us-ability-training-eval-robustness`（多报告均值/样本标准差/95% 区间与稳定性门禁）、
    `us-ability-training-loop-pipeline`（端到端训练闭环流水线、失败即停与幂等重跑）、
    `us-ability-training-loop-api`（训练闭环确定性只读索引与 HTTP 只读 API）、
    `us-ability-training-adapter-consumption`（active adapter 解析校验与回滚即时生效）。
  - v3 登记了两个证据 change：`ability-training-v25-package-integrity-evidence`
    （新格式包缺 normalized_leakage/length_profile/readiness 判 invalid，legacy 包保持兼容）
    与 `ability-training-loop-evidence`（训练 job/run 确定性、评估报告 value/n/null/absent、
    adapter registry 阻止/晋升/回滚/状态审计）。
- 模式必选规格对象：`docs/tide/sprints/spec-driven-ability-training/ability-training-foundation-spec/instance.json`
  - 模板 pin：`doc-spec-driven-spec@1.0.0`。
- 模式必选变更摘要对象：`docs/tide/sprints/spec-driven-ability-training/ability-training-foundation-change-summary/instance.json`
  - 模板 pin：`doc-change-summary@1.0.0`。

上游已实现的 v16–v29 证据在 `zhiyantai-internal` 的 `docs/bench-observation-dogfood.md` §25–§49；
v26–v28 的训练/评估/adapter 注册闭环、v29 的 provenance 与冻结 held-out 评估集导出/校验已落契约与
确定性 fixture 证据（真实 GPU QLoRA/SFT 未运行，fixture adapter 仅用于契约验证，不是可用模型权重）。
本目录不复制实现细节，只固定 Tide 侧的长期规格、边界与迭代入口。

### 执行环境提示

- 上游测试/脚本的 Python 解释器用环境变量 `ABILITY_TRAINING_PYTHON` 指定；本机可使用
  `/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python`，不要假定上游仓库内存在 `.venv`。
- 上游契约实现应落在 `zhiyantai-internal` 的主分支并保持工作区干净；Tide 包内的场景探针只读调用上游 CLI、输出写临时目录，不在多个并发包之间共享修改同一份上游工作区。若上游仍需改动，先提交/部署再启动下一轮，或把一个 Workstream 限制为逐包规划以串行化上游编辑。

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

- 训练/评估闭环（`us-ability-training-loop`）的契约、测试与 fixture-trainer live 证据已实现并登记
  `ability-training-loop-evidence`；真实 GPU QLoRA/SFT 训练未运行，实际模型权重产出属于后续迭代，
  不能把 fixture adapter 当作可用模型权重。
- 真实 GPU QLoRA/SFT 实跑与真实推理评估依赖外部 GPU/远程训练资源，不进入自动 Sprint 队列；资源具备后
  按 `us-ability-training-adapter-provenance` / `us-ability-training-eval-runner` /
  `us-ability-training-adapter-consumption` 的契约补真实 live 证据，不能把 fixture 结果升级为真实模型结论。
- v5 的只读索引/API 故事（`us-ability-training-loop-api`）不新增训练闭环写接口；训练、评估、晋升与回滚
  仍只通过显式 CLI 与门禁命令执行。
- 新格式训练包自 v25 起缺 normalized_leakage/length_profile/readiness 任一块判 invalid；legacy 包
  仍按旧 seed 复算 package_id 并保留 legacy warning（见 `us-ability-training-package-integrity`）。
- 不强制 ability 与 spawn 一一绑定；不可变版本 + append-only 谱系 + spawn 挂载快照保证可追溯。
- 缺失的 token/cost/latency 保持 `null`，不估算、不把积分换算成 token；门禁只按显式策略裁决。
