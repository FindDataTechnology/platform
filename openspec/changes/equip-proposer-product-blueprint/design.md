# Design

## Context

见 proposal.md — Why。事实基线：

- 契约已落地：`openspec/specs/product-blueprint/`、`user-story-acceptance/`、`story-change-relation/`（`story-driven-blueprint` 今日归档）；机检 = `scripts/check-product-blueprint.mjs`（`--strict` / `changes` / `audit` 三模式）；规则源 = `lib/blueprint-rules.js`（`STORY_TRIPLE` / `BLUEPRINT_ROLE_WANTS` / `BLUEPRINT_OUTCOME_ITEM` / `USES_NOT_OBJECT` / `crossCheckRelations`）。
- 提案岗 `tide-proposer` 现有五件技能：`tide-openspec-workflow`、`tide-recon-web`、`tide-recon-github`、`tide-blueprint-map`（团队蓝图）、`tide-platform-map`（能力图）。`product-blueprints/` 与 `check-product-blueprint` 在 persona 与技能面均零命中（`grep -c` 实测 0）。
- 狗粮证据：doubao 提案岗产 `facet-core.yaml` v2 → `check-product-blueprint --strict` 9 错（3×`BLUEPRINT_ROLE_WANTS`、5×`BLUEPRINT_OUTCOME_ITEM`、1×`USES_NOT_OBJECT`）。内容判据优于人手稿（ac-lzd-1/2、ac-oct-1/2、ac-pad-1/2 全带负向对照），说明失败在装配不在能力。
- 工作区根还留着产出的游离副本（`finddata/product-blueprints/facet-core.yaml`），机检从仓根解析 → 该对象从未被 gate 覆盖。

## Goals / Non-Goals

**Goals:**
- 一件 `tide-product-blueprint` 技能进 pack（inline，≤80 行，索引+反射表）
- persona 前置句：写蓝图/故事前必读；产出后必跑 strict、非零退出不得交
- resources.skills 挂载；指针有效（脚本或独立 grep 兜底）
- 真跑验收：同一提案岗在同样 prompt 下产出的蓝图 strict 绿

**Non-Goals:**
- 不改蓝图契约；不重写团队蓝图技能；不做内容评审；不搬工作区根游离文件

## Decisions

### D1 新技能只给 proposer，不给六岗全集

**选择**：`skills[]` 增 `tide-product-blueprint`，只把 `tide-proposer` 的 `resources.skills` 加它。

**理由**：产品蓝图是提案岗的产出物；实施岗/审核岗消费 change 与 story id，不写蓝图正文。给全员会稀释每岗上下文（pack 已有 5 件技能）。

**备选**：扩成「蓝图画布全集给全员」——被否（与「技能是岗位反射」纪律相悖）。

### D2 技能正文形态沿用「索引+反射表」

**选择**：正文字段表 + 每条一个可复制命令 + 指针（`lib/blueprint-rules.js` 的错误码表、`scripts/check-product-blueprint.mjs` 的三模式）。不复制 `product-blueprint/spec.md` 正文。

**理由**：契约文件会演进（如 component id 空间今天刚从 kebab 收敛到 PascalCase 实际由 gate 决定），复制必然漂移；引用错误码与命令可机检。

### D3 写后必跑 strict 写进 persona，不靠技能自觉

**选择**：persona 固定动作里加一句：「产出/修订 `product-blueprints/*.yaml` 后，交付前必须 `node scripts/check-product-blueprint.mjs --strict <file>`，非零退出不得交。」

**理由**：技能是参考资料，persona 是每回合固定动作；「写完即验」属于固定动作级别（与既有「写完 runs 规格校验 strict」同款）。狗粮失败恰是该动作缺席。

### D4 蓝图位置纪律写进技能：仓内，不落工作区根

**选择**：技能「工件位置」节明确 `product-blueprints/<product>.yaml` 相对仓根；工作区根同名目录不是 gate 的对象。

**理由**：狗粮产出的游离副本证明了「两处都叫 product-blueprints」的歧义；gate 只在仓内跑。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| manifest 三方并行写（recon / platform-catalog / 本 change） | 先落者入库、后到者追加；`git add` 单文件不用 `-A` |
| 技能与契约再次漂移 | 指针到错误码与命令；若 `equip-tide-implementer-knowledge` 的指针闸先落，直接并入 |
| 提案岗仍把蓝图写去工作区根 | D4 明确位置纪律 + 真跑验收以仓内路径判据 |
| `fleet-packs` 是仓外仓，本条 change 的 tasks 多在它里面 | tasks 点明跨仓路径；派发用 `--repos` 或 note 指明 `fleet-packs` 路径（与既有跨仓纪律同款） |

## Migration Plan

1. 写 `tide-product-blueprint` 技能正文（≤80 行）。
2. `tide-coding-roles` manifest：`skills[]` +1、proposer `resources.skills` +1、persona 前置句。
3. 指针有效性：跑脚本或逐条 grep 兜底。
4. 真跑验收：doubao 提案岗用同一 prompt 产蓝图 → `check-product-blueprint --strict` 绿（对比本 change 立账时的 9 错基线）。
5. 归档。

## Open Questions

- 真跑验收需要 fleet 运行时 + doubao 凭证——若派发环境不具备，tasks 4.x 标 `env_gated_pending`，不假勾。
- 技能正文中 `uses.components` 的 id 形态（PascalCase vs capability-index 的 kebab）：以 `scripts/check-product-blueprint.mjs` 实际解析结果为准，技能正文写「以机检错误码为准，不自造 id 形态」。
