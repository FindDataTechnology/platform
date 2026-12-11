# Design

## Context

见 proposal.md — Why。决定实现形状的事实：

- `conversational-build` 契约已在执行：多轮结构化草稿 + 人确认唯一写门 + 逐字段采用 + 可追溯来源；`studio-ai-drafting` 的「AI 起草是加速器非自动化」。**蓝图共创复用这套语法，不另造。**
- 平台能力图已就位（`platform-blueprint-catalog` 在途）：catalog.json 将有 component/domain/capability 三物种，蓝图 `uses` 段直接引用。
- tide 台账：`task_ledger` 有 `change_id` 列（单向），gate 四项 task 级检查已稳定（含 pass-with-note 与 CI 桥）。故事级聚合是**之上的纯函数**，不改门。
- facet-components 范原件可消费（DataTable/DashboardGrid/FilterBar/KPIRow/States 全在）；facet/web 经既有 alias 可用。
- 蓝图存放：`product-blueprints/<product>.yaml`（与 `fleet-packs/blueprints/`（团队蓝图，JSON）区分；后者不改）。

## Goals / Non-Goals

**Goals:**
- 产品蓝图 YAML 工件 + strict 校验（vision/problem/roles/outcomes/out_of_scope/user_stories）
- 每条 story：价值三元组 + Given/When/Then 场景
- story↔change 多对多、双向登记、可反查、强制（无 story 必须显式豁免）
- 故事级 gate 聚合（纯函数；verified 当且仅当 change 全 pass + 场景全有证据）
- 人机共创走 conversational-build 语法（三通道）
- 管理 dashboard 吃 facet-components 狗粮

**Non-Goals:**
- 不改 tide gate 本体（聚合层不改四项检查）
- 不把蓝图塞进 openspec/changes（生命周期不同）
- 不手搓 UI（dashboard 必须用 facet-components）
- 不做跨产品组合视图（v1 单产品）
- 不改 fleet-packs 的团队蓝图（别名冲突：本项目术语「产品蓝图」vs「团队蓝图」，文档需显式区分）

## Decisions

### D1 蓝图 YAML 独立存放（`product-blueprints/`）

**选择**：根目录 `product-blueprints/<product>.yaml`；不在 `openspec/` 内，不在 `fleet-packs/` 内。

**理由**：生命周期长于 change（change 归档不带走蓝图）；与团队蓝图（fleet-packs/blueprints JSON）在目录上物理区分，防两概念混淆。

### D2 story↔change 多对多、双侧登记、单源校验

**选择**：蓝图侧 `user_stories[].links.changes[]`；change 侧 proposal frontmatter `stories:`。校验器核对两侧一致（单侧登记即红）。两侧只写 id 不复述内容。

**理由**：用户明确要「解耦但关系要写上，方便迭代管理」。多对多符合现实（一 change 多 story、一 story 多 change）；双侧登记让任一方向反查都无需第三份副本；校验器保证不漂移。

### D3 故事级聚合是纯函数，不改 gate

**选择**：`storyVerdict(story, changes, tasks, evidence)`——纯函数读台账 + 蓝图；verified 判据 = 关联 change 全 pass ∧ 场景全有证据。CLI 与 dashboard 都调同一函数。

**理由**：gate 是 task 级的稳定契约；故事级是聚合语义，新造「第五项检查」会把两层职责混在一起。纯函数可单测、可在任何读面复用。

### D4 共创复用 conversational-build，不另造采用门

**选择**：蓝图共创是该语法下的一个新「构建面」——同一回合模型、同一草稿评审、同一采用门，草稿的「目标对象」是蓝图 YAML。若该语法当前只支持三桶形态，则在其统一的草稿—采用协议内加「产物为蓝图字段集」的形态（实施第一步验证）。

**理由**：另造一套采用门会分裂「人确认是唯一写门」这条全仓纪律；且 Blueprint Studio 等面已证明该语法可承载不同产物形态。

### D5 dashboard 必须吃 facet-components

**选择**：facet `/blueprints` 页面用 `DashboardGrid` + `KPIRow` + `DataTable` + `FilterBar` + `States` 构成；页面代码零手搓 table/card。

**理由**：用户明说「dashboard 优先用系统提供的基础能力」——这正是 facet-components 的第一块真实产品面，也是验证范式层「够不够造真实产品」的真机检验。写完即证明范式层可用或暴露缺口。

### D6 无 story 的 change 走显式豁免

**选择**：新 change proposal 必须有 `stories:`（非空）或 `story: none` + `story_exempt_reason`。豁免可审计（审计视图全列）。

**理由**：强制关系是「蓝图驱动开发」的实质；一刀切强制会卡纯基础设施 change（本仓就有很多），所以给显式豁免但让它可见——「默认关联、豁免须声明」与既有「unknown ≠ pass」同族纪律。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 「产品蓝图」与「团队蓝图」术语混淆 | 目录物理区分 + 文档显式对照表 |
| conversational-build 语法不支持 YAML 产物形态 | 实施第一步验证；不支持则在该语法的统一协议内加形态（D4），不另造门 |
| 故事级聚合与 task gate 语义错位（如 env-gated） | 聚合器对 `env_gated_pending` 单独处理：story 保持 ready 不 verified，读面标注「设备尾巴未验」（沿用门语义） |
| 多对多关系被滥用（一个 change 挂 10 个 story 逃避验收粒度） | 审计视图显示每 story 的 change 数分布；实施时可加软告警阈值 |
| 蓝图 YAML 被人直接改坏 | strict 校验在 pre-commit 或 CI 跑；损坏的蓝图进不了读面 |

## Migration Plan

1. （验证）conversational-build 能否承载 YAML 草稿产物形态；不行则加形态（最大学问在此）。
2. 蓝图 YAML 契约 + `check-product-blueprint` 校验器（strict）+ 示例蓝图一份。
3. story↔change 双侧登记：change 模板加 `stories:`/`## Stories`；校验器核对一致；豁免与审计视图。
4. `storyVerdict` 聚合器纯函数 + 单测（四态：verified/blocked/ready/证据缺）。
5. `tide blueprint list|show` CLI。
6. facet `/blueprints` dashboard（facet-components 构成）。
7. 端到端验收：一个真产品蓝图 → 共创产草稿 → 人采用 → 拆 2 change（一后端一前端）关联同 story → tide 派发 → gate → 故事 verified 出现在面板。
8. 归档。

## Open Questions

- conversational-build 的草稿「三桶形态」是否可扩展为任意字段集（D4 的验证点）——这是本 change 的最大学问，实施第一天必判。
- 蓝图的 `uses.domains[]` 引用 `platform-blueprint-catalog` 的 domain 物种——两 change 落地顺序：catalog 先行或并行均可（引用校验器可先对静态 domains.json 兜底）。
