# Pack → Ability 分层：从"每域几十个包"收敛到"少量方案 + 能力目录"

> 状态：进行中（判据已落地可跑，处置未开始）。对应 openspec change：`openspec/changes/ability-pack-layering-gate`；
> 对应蓝图故事：`product-blueprints/ability-layer.yaml` v8 → `us-ability-pack-layering`（draft）。
> 基线证据：`docs/ability-portfolio/ability-layering-lint-2027-01-01.{md,json}`。

## 1. 结论先说

问题不是"包太多需要删"，是**能力被复制粘贴在包里**。按 2027-01-01 线上注册表实测（49 个 pack）：

| 分类 | 数量 | 含义 |
|---|---|---|
| solution（领域解决方案） | 15 | 有团队编排（`team.state=present`）或 `badge=blueprint`，本该只声明"挂哪些能力" |
| ability（单职责工具包） | 8 | `toolkit` 且 ≤2 skill，本就该是能力本体或能力壳 |
| bundle（混装） | 26 | 既不是编排也不是单职责，技能挤在一个包里 |

违规基线（`scripts/lint-pack-ability-layering.py`）：

- **R1 fail 15**：15 个 solution 中**没有一个**声明 `uses.abilities`，能力全靠内嵌 skills。
- **R2 warn 16**：16 个混装包技能数 > 3，没有拆分/退役计划。
- **R3 warn 13**：13 组技能名在两个以上包里各存一份（266 个 skill 条目去重后 253）。
- **R4 无样本**：因为没有任何 solution 引用 ability，能力引用这层在 pack 侧等于**尚未启用**
  （`ability-layer.yaml` O6 写的"回写 pack abilityRefs"还没发生）。

换句话说：Ability 层（注册表、API、CLI、可见面、灰度、导入）已经在跑，**pack 侧没有接入它**。
所以这一层要做的不是再建能力体系，而是把 pack 改成"选择 + 编排"，并让回退当场变红。

## 2. 三物种判据（唯一口径）

| 物种 | 判据 | 里面能放什么 |
|---|---|---|
| **solution**（领域解决方案） | `team.state=present` 或 `badge=blueprint` | 只放编排：`uses.abilities`、多智能体协同流程、领域约束与验收；**不放技能实现** |
| **ability**（能力） | 单职责，`toolkit` 且 ≤2 skill，或 Ability 注册表里的 `ability/1` 对象 | 一个能力一件事，带版本/digest/契约 |
| **bundle**（混装，待拆） | 其余 | 过渡态，必须带拆分或退役计划，不允许长期存在 |

一个领域的目标形态：**1 个 solution + N 个被它引用的 ability**，而不是 N 个各带一份技能的包。

## 3. 两条挂载通道（决定权限与可见性）

1. **运行时选挂**：会话/任务执行时按需解析 ability 引用，产出不可变挂载快照（O1/O2 既有能力）。
2. **长期配置**：用户/团队给某个智能体长期绑定 ability 集合，落成绑定记录，版本升级按 O4 的升级安全策略走。

这两条通道都必须经过同一个解析内核与同一个 RBAC 判点，不允许在 pack 侧另开一套。

## 4. 四条硬要求

1. **能力只存一份**：同一技能名只允许出现在 Ability 层；pack 里出现两份即 R3。
2. **方案必须声明引用**：solution 无 `uses.abilities` 即 R1，不许拿内嵌 skills 顶替。
3. **混装必须有处置计划**：R2 触发的包要么拆成 solution + ability，要么退役，计划要落盘。
4. **引用必须可解析**：声明的 ability 必须在能力目录里存在（R4）；没有目录就判 `unknown`，不许当通过。

## 5. 迁移四步（每个领域一次，可并行、可回滚）

1. **定 solution**：在域内选一个已有编排包作 solution 基线（或新建），清空其技能实现。
2. **上收能力**：把该域被复用的技能抽成 ability（`facet ability publish` / 领域导入器），拿回 version + digest。
3. **接引用**：solution 的 manifest 写 `uses.abilities`，删掉内嵌 skills；跑闸确认 R1/R3 归零。
4. **收尾**：R2 的混装包逐个拆或退役（deprecate → 引用清空 → retire），退役前先确认没有 solution 还引用它。

迁移顺序不按"域大小"，按**引用密度**：先做被别的域引用的公共能力（`facet-core` 系、账本、报表、通知），
再做单域私有能力；否则拆一个域会不断被其他域的重复技能拖回去。

## 6. 怎么算完成（可跑验收）

```bash
python3 scripts/lint-pack-ability-layering.py --self-test        # 判据自身有效（6 样本）
python3 scripts/lint-pack-ability-layering.py --out-dir docs/ability-portfolio   # 对线上注册表出基线
python3 scripts/lint-pack-ability-layering.py --ability-source <能力目录 URL|JSON>  # R4 真解析
python3 scripts/lint-pack-ability-layering.py --baseline docs/ability-portfolio/ability-layering-lint-baseline.json  # 棘轮
node scripts/check-product-blueprint.mjs product-blueprints/ability-layer.yaml
```

一个域算迁移完成的判据（四条同时成立）：

- 该域 solution 的 R1 违规为 0（全部声明 `uses.abilities`）；
- 该域内 R3 违规为 0（同一技能不再跨包重复）；
- 该域 R2 违规为 0 或每条都有已落盘的拆分/退役计划；
- `--ability-source` 接上能力目录后，该域引用全部可解析（R4 fail = 0）。

## 7. 已知边界

- 闸是**静态判据**，只判结构，不判"这个 ability 到底做得好不好"；能力质量由 Ability 层评测承接。
- badge 现状偏多（blueprint/toolkit/assistant/facade 等），`classify()` 已按"团队编排优先"兜底；
  badge 收敛到三类后判据会更准（列入后续）。
- 闸已进 CI（`.github/workflows/ability-layering-gate.yml`）：`--self-test` 阻断，线上跑基线棘轮（`continue-on-error`，
  注册表不可达不阻断）；棘轮基线 `docs/ability-portfolio/ability-layering-lint-baseline.json` 由实测生成，
  **只拦新增、不阻断历史欠账**——现在 15 条 R1 不会再涨，也不会把所有人挡在门外。
- story 仍是 `draft`：workflow 只在本机验证过，没在 main 上连续跑绿，不手改 `verified`。

## 能力建设 backlog：先看「哪些工具面还没有能力承接」

撤方案包内嵌 `mcpServers` 的前提，是那个工具面已经有能力承接。这个前提现在可以量：

```bash
python3 scripts/ability-tool-surface-matrix.py --out-dir docs/ability-portfolio
# → docs/ability-portfolio/ability-tool-surface-matrix-<date>.{md,json}
```

2027-01-01 线上实测（能力 58 / pack 49 / MCP server 32）：**已有能力承接 11，无能力承接 21**。无能力承接里被用到最多的几个（按在用包数排）：

| server | 在用包数 | 例 |
| --- | --- | --- |
| `fd-quant` | 6 | 投研晨会、柏讯 · 商业分析工作台 |
| `wire-build-mcp` | 6 | 官网内容团队、柏讯 · 数据自助分析 |
| `fd-paper-trading` | 5 | 柏讯 · 投研交易舱、模拟交易工作台 |
| `fd-info` | 4 | 官网内容团队、晨报情报站 |
| `vaas-wanxing` | 4 | 内容制作团队、萬星 · 视频创作与发布工作台 |
| `fleet-architect` | 3 | 团队主理人、团队架构师、蓝图构造师 |

这张表就是能力建设的排期依据：**从上往下造能力**，造一个就能拆一批包的内嵌工具面。反过来先拆包、后造能力，等于把在跑的工具面拆空——ERP 试点里 `erp-ledger-core@1.0.0` 的 `mcpServers` 是空的，就是活例子（已补成 1.0.1）。

清单不是一次性结论：脚本只读线上能力目录与 pack 详情，重跑即最新；`ability-tool-surface-matrix-<date>.json` 与 `.md` 同日同源。
