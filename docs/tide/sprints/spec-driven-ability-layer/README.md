# ability-layer · Spec-Driven 基线文档

本目录是 ability 层（版本化 ability 对象 → 注册表与运营面 → 升级安全 → 运行健康 → 通道治理/灰度/回滚 →
领域能力导入）的 Tide `spec-driven` 开发模式基线。选它不是把方向做重，而是因为这条线同时有：

- 跨产品面的长期契约：ability/1 对象与不可变版本、解析内核与挂载快照、RBAC 裁决点、通道晋级门禁
  三态决策、灰度 cohort 与 outcome 观测、领域导入 manifest，接口一旦松动会同时影响运行时、CLI、
  可见面与领域导入；
- 快速迭代中的实现面（v1–v8 连续演进、法律 8 个 ability 已在线上），需要稳定的「规格唯一事实源」
  而不是零散提交与口头约定；
- 大量需要可复跑验收的边界（同版本不同内容被拒、跨 major 破坏性声明、生命周期门禁、fail-closed 门禁、
  缺技能 blocked 不占位、旧表补列不丢历史行）；
- 地基完成后天然可按领域/故事并行（多领域导入、多个 workstream 共享 18 槽），需要一个把边界写清、
  允许并行推进而不互相踩的基线。

`spec-driven` 的「规格是唯一事实源，先写规格与设计约束，再按规格实现并验证一致性」正好把每次改动
先落到可审查的 `spec` 对象，再由 `change-summary` 给出证据与残余风险；地基完成后，并行由多个
绑定同一蓝图的 Workstream（各自领域/故事，共享槽位）承接。

## 基线文件

- 产品蓝图：`product-blueprints/ability-layer.yaml`（v2；7 条已实现故事 2026-12-29 用户批准后
  `status: ready` 待 Tide 台账 gate 判词判绿，1 条规划故事 `status: draft`）
  - 已实现并由场景证据承接（`links.changes: [ability-layer-evidence]`）：
    `us-ability-versioned-object`、`us-ability-registry-api`、`us-ability-rbac-operator`、
    `us-ability-upgrade-safety`、`us-ability-runtime-health`、`us-ability-channel-governance`、
    `us-ability-domain-import`；
  - 规划中（无 links、不补证据）：`us-ability-multi-domain-rollout`（把领域导入推广到法律以外领域，
    按领域并行）。
- 模式必选规格对象：`docs/tide/sprints/spec-driven-ability-layer/ability-layer-foundation-spec/instance.json`
  - 模板 pin：`doc-spec-driven-spec@1.0.0`；9 条 REQ（REQ-OBJECT-01 … REQ-ROLLOUT-09）。
- 模式必选变更摘要对象：`docs/tide/sprints/spec-driven-ability-layer/ability-layer-foundation-change-summary/instance.json`
  - 模板 pin：`doc-change-summary@1.0.0`。
- 场景证据 change（活跃）：`openspec/changes/ability-layer-evidence/`
  - `acceptance.yaml` 15 条 `command-succeeds`，覆盖 7 条已实现故事的全部 Given/When/Then 场景，
    全部是仓内可复跑 `node --test` 命令（临时 sqlite / 本地路由 harness，不写线上、不需网络）。
- 基线文档登记 change（已归档）：`openspec/changes/archive/2026-12-29-ability-layer-baseline-docs/`，
  规格合入 `openspec/specs/ability-layer-baseline-docs/spec.md`。
- 线上实证：`docs/ability-layer.md` §6（deploy/facet `facet-801814c`，`/api/abilities` count=8，
  legal-research@1.2.0 经 `confirmation_required` 显式确认后 stable 1.1.0→1.2.0，resolve 8 个绑定 200，
  写接口无身份 401）。

## 模式口径：地基 spec-driven，并行由 Workstream 承接

| 阶段 | 模式/载体 | 目标 |
| --- | --- | --- |
| 地基（本目录） | `spec-driven` | 蓝图 + 规格 + 边界 + 证据声明成为唯一事实源；故事 `draft` 到有证据可查 |
| 并行推进（地基之后） | 多个 `spec-driven` Workstream，各自 `--domain` / `--blueprint ability-layer` | 领域补齐与导入、通道/观测增强、长尾故事各自推进，共享 18 槽与门禁 |

- 没有把模式切成 `fast-sprint` 直接批量跑：地基阶段契约还在收紧，批量实现容易把错误契约放大；
  地基落定后，单条故事内部若已是「规格清楚、只需落地」，可以在 Workstream 上用 `--strategy` /
  `--max-items` 控制批大小，而不改蓝图与规格口径。
- 槽位保持统一配置（18 并发，env 驱动，不写死），多 Workstream 共享。

## 基线文件位置

- 产品蓝图：`product-blueprints/ability-layer.yaml`
- 规格对象：`docs/tide/sprints/spec-driven-ability-layer/ability-layer-foundation-spec/instance.json`
- 变更摘要对象：`docs/tide/sprints/spec-driven-ability-layer/ability-layer-foundation-change-summary/instance.json`
- 证据 change：`openspec/changes/ability-layer-evidence/`
- 本说明：`docs/tide/sprints/spec-driven-ability-layer/README.md`

## 持续迭代流程（Spec-Driven）

1. 从 `product-blueprints/ability-layer.yaml` 选一条故事或确认其验收场景；若场景需要调整，先改蓝图
   （version+1、updated、history 追加），再改规格。
2. 新建 change，**先更新规格对象**：补/改 `REQ-*` 需求、接口契约与可执行验证命令（specify），
   再把设计映射到模块与数据流（design）。设计发现缺口时先改规格。
3. 按规格实现并验证（implement / verify）：每条场景对应仓内可复跑命令（`node --test …`），
   保留真实输出，不伪造 pass；涉及线上可见面时另在 `docs/ability-layer.md` 留痕线上实证。
4. land 时补全 `change-summary` 对象（`doc-change-summary@1.0.0`），并做双侧登记：
   `openspec/changes/<change>/proposal.md` 的 frontmatter + `## Stories`，以及蓝图对应故事的
   `links.changes`。故事 `status: verified` **只能**由 Tide gate/verdict 按不过期证据判定，不手改。
5. 运行机检：
   - `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-layer.yaml`
   - `node scripts/check-story-acceptance-decl.mjs <change>`
   - `openspec validate <change> --strict`
   - 用 `lib/development-doc-objects.js` 的 `validateObjectDocument` 校验两个对象实例
   - `node scripts/check-product-blueprint.mjs changes --json`（关注本方向 change 是否 0 errors）
   - `node facet/cli/facet.js mode explain spec-driven --strict --repo .`
6. 需要持续并行推进时，创建绑定本蓝图的 Workstream（地基期先 `pause`，验收后再 `resume`）：
   - `node facet/cli/facet.js workstream create --id ability-layer --mode spec-driven --repo . --blueprint ability-layer --name "ability-layer 地基"`（注意 `create` 没有 `--paused`，创建后立刻 `pause`）
   - `node facet/cli/facet.js workstream pause --id ability-layer --reason "spec-driven baseline"`（地基冻结；地基完成后 `resume`）
   - `node facet/cli/facet.js workstream tick --id ability-layer`（手动触发一次，或由 supervisor 自动 tick）
   - 并行领域：`node facet/cli/facet.js workstream create --id ability-layer-<domain> --mode spec-driven --repo . --blueprint ability-layer --domain <domain> --name "ability-layer <domain>"`（每个领域一个，共享 18 槽）

## 边界提醒

- 多领域推广（`us-ability-multi-domain-rollout`）目前是规划故事，不宣称已实现；已有线上实证的是法律
  serious-text 8 个 ability（`docs/ability-layer.md` §6）。
- 不改写已发布版本内容：变更必须发新版本 + 新 digest；缺技能如实 blocked，不生成占位 skill。
- 训练/评估闭环属 `ability-training.yaml`，ADM 选项打分模型属 `ability-decision-model.yaml`，
  法律领域交付形态属 `law-workbench.yaml`；本蓝图只管 ability 对象与治理链路，不重复这些方向。
- 自动化验收命令不依赖线上 token/集群；线上可见面证据单独在 docs 留痕。

## 2026-12-29 晚进展：故事批准与 verified 判定快照

- 用户批准（“好，直接做吧”）后，7 条已实现故事由 `status: draft` 置为 `status: ready`；规划故事
  `us-ability-multi-domain-rollout` 保持 `draft`。没有手改任何故事为 `verified`。
- 逐条复跑 `openspec/changes/ability-layer-evidence/acceptance.yaml` 的 15 条命令：15/15 pass
  （实测记录见本目录 `ability-layer-gates-snapshot.json`，逐项带 `id=<story>.<scenario>` 与
  `evidence.at`）。快照格式是 `tide blueprint --gates` 的输入（`{changes:[{changeId, gate}]}`）。
- 判定结果（`node scripts/tide-blueprint.mjs list --product ability-layer --json`）：
  - 带 `--gates docs/tide/sprints/spec-driven-ability-layer/ability-layer-gates-snapshot.json`：
    `gateSource: fixture`，`verified: 7 / ready: 0 / draft: 1 / verifiedRatio: 0.875`，
    7 条已实现故事全部判 `verified`，规划故事保持 `draft`（`not_approved, no_linked_change`）。
  - 只用 Tide 台账（`~/.facet/tide.db`，`gateSource: ledger`）：当时 `ready: 7 / draft: 1 / verified: 0`，
    原因均为 `change_not_passed, evidence_missing`——现有台账里没有 `ability-layer-evidence` 的
    `task.gate` 事件，新 workstream/sprint 流程还没把门禁判词回写台账。**已由下方「gate 判词桥」补齐**：
    现在无 `--gates` 时 `gateSource: ledger+receipts`，`verified: 7 / ready: 0 / draft: 1`。

## 2026-12-29 晚进展：gate 判词桥落地（board 自动判 verified）

- 新增 `scripts/tide-gate-record.mjs`：真实执行 `openspec/changes/<id>/acceptance.yaml` 的每条
  `command-succeeds`（exit 0 才 pass，失败如实 fail 并退出 1），把 change 级判词写入
  `~/.facet/blueprint-gate-receipts.json`（`TIDE_GATE_RECEIPTS` 可覆盖，按 changeId 去重保留最新）。
- `scripts/tide-blueprint.mjs`：`gatesFromLedger` 额外读取 receipt 文件并入执行面（同 rank 规则：
  `pass > block > unknown`，同级取最新），`harvestStoryEvidence` 产出 `<story>.<scenario>` 证据；
  `buildBoard` 的 `gateSource` 在有 receipt 时为 `ledger+receipts`。
- 实测：`node scripts/tide-gate-record.mjs --change ability-layer-evidence` → 15/15 pass；
  `node scripts/tide-blueprint.mjs list --product ability-layer --json`（不带 `--gates`）→
  `gateSource: ledger+receipts`, `kpis {total:8, verified:7, blocked:0, ready:0, draft:1, verifiedRatio:0.875}`。
- 单测 `scripts/tide-gate-record.test.mjs` + `scripts/tide-blueprint.test.mjs` 合跑 19/19 pass。
  旧的 `--gates` 快照 `ability-layer-gates-snapshot.json` 仍保留为历史 fixture；日常判定以台账 + receipt 为准。

## 2026-12-29 晚进展：多领域推广试点（ERP）

- 选最小领域 `erp`（1 个 ability：`erp-ledger-core`，需 `erp-ledger-discipline`，技能在
  `$HOME/finddata/fleet-packs/erp/erp-ledger-kernel-pack/skills`）做首个试点。dry-run：
  `declared 1 / ready 1 / blocked 0 / missingSkills 0`；线上 `--apply`：`201` 发布
  `erp-ledger-core@1.0.0`（digest `48f45277…`），线上 `/api/abilities` 变为 9 个（8 法律 + 1 ERP）。
- 验收发现的两个待办已收口（见 `docs/ability-layer.md` §6「ERP 试点」）：
  1. 线上 RBAC 已 seed：团队策略 `team-finddata-ability`（team `finddata`，`api:ability/*`）+
     14 条 `finddata:viewer` / `finddata:maintainer` 角色策略，线上 `/api/rbac/policies` 2517 条；
     用 `viewer` + `teamId: finddata` 的 agent 身份重验 `POST /api/abilities/resolve` 返回 **200**
     （解析 `erp-ledger-core@1.0.0`），无身份仍 401（fail-closed）。
  2. 本机 runtime（loopback 无登录）的 `localIdentity().groups=[]`，本地 POST 写 ability 返回 403；
     本地写路径验收需要本地身份/策略配置，不能拿线上 token 冒本地身份（保留为已知限制）。
- 后续按领域拆 Workstream 并行（`ability-layer-<domain>`），沿用 18 槽与同一蓝图；ERP resolve
  线上验收已通过。其余领域已按同一流程推广（详见 `docs/ability-layer.md` §6「多领域推广」）：
  - `securities-trading` 3/3 ready 上线；`education` 2/3 ready（1 blocked）；`gov-politics` 1/2 ready
    （1 blocked）；`investment-research` 10/13 ready（3 blocked，缺 25 个技能）；`video-creation` 0/3
    ready（缺 `fd-vaas-*` / `content-studio`，未 apply）。线上 `/api/abilities` 共 25 条，
    `resolve` 抽验 `lesson-preparation`、`policy-transmission-analysis`、`macro-region-analysis` 均 200。
  - 被技能目录缺失阻塞的能力如实保持 blocked，不生成占位 skill；补齐技能目录后可重跑同一导入。

## 2026-12-30 进展：RBAC seed 入仓与剩余领域补齐

- `scripts/rbac-policy-seed.mjs` 内置 `--team <teamId>`（先确保团队策略 `team-<team>-<service>`，再按模板落
  `<teamId>:<roleId>` 岗位策略）与 `--reconcile`（定义漂移时就地 upsert）；线上 `ability` 策略已按此
  脚本 reconcile 2 条（`ability-maintainer-publish`、`ability-maintainer-relation-record`）。
- `rbac/services/ability.json` 的 `publish` / `relation-record` 动作 kind 由 `write` 修正为 `create`，
  与 `lib/ability-auth.js` / `lib/rbac-wire.js` 对齐；`rbac-onboarding check --service ability` 通过，
  `/api/rbac/authorize` 验证 `create api:ability/publish` / `relation-record` 为 allow、`update` 被岗位收窄拒绝。
- 技能目录扩展后补齐：`store-business-checkup`（micro-presets）与 `video-creation` 全部 3 条（vaas-presets /
  content-studio）上线；线上 `/api/abilities` 共 **29** 条，`resolve` 抽验新增 `video-production`、
  `store-business-checkup` 均 200。仅剩 5 个技能名在本机未找到（education 1、gov-politics 1、investment-research 2 条 blocked）。
- 下一步：剩余 4 个 blocked ability 已按 ability 拆成 4 条具体故事（蓝图 v3），改走 **Tide Fast Sprint** 批量并行 workstream `ability-layer-rollout`（`mode=fast-sprint`、`maxItems=4`、`maxSlots=18`），每个包只新增独立技能目录与独立证据文档、以导入器 dry-run 验收到 ready；详见 `docs/tide/sprints/fast-sprint-ability-layer/README.md`。原 spec-driven `ability-layer` workstream 保留为地基基线与证据历史。

## 2026-12-30 最终收口：Fast Sprint 4 条故事全部上线并 verified

- 剩余 4 个 blocked ability 已由 Fast Sprint workstream `ability-layer-rollout` 两轮 run 推进：run 1（`run-ability-layer-rollout-20261230-015425-1`）3 包集成、pkt-004 `no_changes`；run 2（`run-ability-layer-rollout-20261230-021737-1`）4/4 集成，pkt-004 经 cherry-pick `1d51052bb0` 进入主线；两 workstream 均已 pause。最终 8 个新增技能目录在 `docs/vertical-packs/skills/`，4 份证据文档在 `docs/tide/sprints/fast-sprint-ability-layer/evidence/`。
- 线上 `ability-domain-import.mjs --apply` 后 `/api/abilities` **29→33**，`edu-catalog-watch`、`source-readiness-monitoring`、`info-source-dashboard`、`industry-chain-analysis` 均 1.0.0；四条经 RBAC viewer agent 凭证 `POST /api/abilities/resolve` 全部 **200**，`education 3/3`、`gov-politics 2/2`、`investment-research 13/13`，0 blocked。
- 蓝图升至 **v5**：4 条故事均 `ready` 并挂 `links.changes=[ability-layer-rollout-evidence]`；`scripts/check-ability-rollout-story.mjs` + `acceptance.yaml` 的 12 场景经 `tide-gate-record` 全 pass，旧 15 场景重跑全 pass；最终 board `kpis {total:11, verified:11, blocked:0, ready:0, draft:0, verifiedRatio:1}`（27/27 场景有声明），不手改 verified。详见 `docs/ability-layer.md` §6 与 `docs/tide/sprints/fast-sprint-ability-layer/README.md`。
