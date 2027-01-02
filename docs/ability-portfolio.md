# Ability Portfolio：细分领域 Ability 的建设、展示与看板管理

> 2026-12-30 审计快照。数据源：`web/public/domains.json`、`objects/instances/<domain>-solution/instance.json`、线上 `GET /api/abilities`（`https://facet.finddatatech.cloud`）。
> 复跑：`node scripts/ability-portfolio-audit.mjs --online https://facet.finddatatech.cloud`

> Batch 2 落地后最新数字（2026-12-30）：**17 live / 0 capability-only**，abilities **49/49**，solution capabilities 71（59 declared / 12 planned）；下文 §1 保留为 Batch 1 前的审计基线，Batch 1 结果见 §5，Batch 2 结果见 §7。

## 1. 初始审计（Batch 1 前）：不是「没有能力」，是「方案能力没有转成 Ability」

**17 个领域 · 7 个已上线 · 10 个只有 solution capability、0 条 ability · 0 个完全空白**

- 已上线 7 个领域：33 条 ability 声明，线上 33 条全部存在（33/33）。
- 未上线 10 个领域：`law-workbench`、`data-ontology`、`serious-social`、`bench`、`marketing`、`facet`、`commitment-market`、`wanxing`、`yizuo-platform`、`ecommerce`。
- 这 10 个领域的 canonical solution 文档里已有 **47 个 capability 声明**（39 `declared` / 8 `planned`），其中 9 个带显式 `skills` 字段；其余多为 MCP/API/入口工作流形态。
- 17 个领域合计 71 个 solution capability（59 declared / 12 planned，21 个带 skill 名）。
- 10 个待建设领域的 `domains.json.backing` 全部是 `kind: none` 或 pack 未绑定 `packBindings`，所以当前 `check-domain-abilities.mjs` 会跳过空 `abilities[]` 而不报错——「没建设」在门禁里是静默的。

| 领域 | solution capabilities（已声明/规划） | 带 skill 的 capability | backing | 建议构造模式 |
| --- | --- | --- | --- | --- |
| `law-workbench` | 5（5/0） | 1 | none | skill-first（已有 3 个技能可复用） |
| `commitment-market` | 5（2/3） | 2 | none | skill-first（pack 中已有 2 个技能） |
| `facet` | 7（7/0） | 5 | pack/未绑定 | skill-first（pack 中已有技能） |
| `yizuo-platform` | 6（6/0） | 1 | pack/未绑定 | skill-first + workflow |
| `data-ontology` | 5（3/2） | 0 | none | mcp-assisted（zhiyantai） |
| `marketing` | 5（3/2） | 0 | none | mcp-assisted（market-public / marketing-signals） |
| `bench` | 3（2/1） | 0 | none | mcp-assisted（zhiyantai） |
| `serious-social` | 4（4/0） | 0 | none | workflow-entry（智语房间/IM 桥） |
| `wanxing` | 4（4/0） | 0 | pack/未绑定 | mcp-assisted（vaas-wanxing） |
| `ecommerce` | 3（3/0） | 0 | none | workflow-entry（店面读面/下单 API） |

三个断点：

1. **方案 → Ability 断点**：solution capability 只是「这个领域应该能做什么」，还没有被转译成有 owner、skills/MCP、契约、版本、验收场景的 ability；`planned` capability 也不应直接冒充 ability。
2. **展示断点**：`#/abilities` 当前把公共目录、运营摘要、版本化注册表、详细管理控件叠在同一页，且只读 `domains.json` 里已声明的 ability——10 个待建设领域在页面上直接消失，也没有按领域的覆盖概览。
3. **管理断点**：现有注册表详情（版本/通道/灰度/健康/挂载/授权）是单条 ability 的操作面，但缺少「领域 × 状态 × 构造阶段」的 portfolio 看板，无法一眼看到缺哪些领域、哪些已声明未上线、哪些只是 planned、谁在建设。

## 2. 目标：一个账本 + 两个面 + 一条流水线

### 2.1 单一账本：`ability-portfolio`

由以下来源合成，不新造第二份手工表：

- `objects/instances/<domain>-solution` 的 `capabilities[]`（意图层：领域需要什么）
- `web/public/domains.json` 的 `abilities[]` + `backing.packBindings`（声明层：已登记的 ability 与技能/pack 绑定）
- 线上 `/api/abilities`、`/api/abilities/:id/health`、`mounts`（运行层：版本/通道/健康/挂载）
- 蓝图故事 + gate receipt（验证层：verified/证据）

统一状态机（领域与 ability 两级都用）：

`planned capability → declared ability → ready（dry-run） → published（线上可解析 resolve=200） → verified（gate receipt pass） → healthy（有挂载与健康数据）`

领域级覆盖状态：`covered-live`、`partial`、`capability-only`、`blank`。审计脚本 `scripts/ability-portfolio-audit.mjs` 已可输出当前 `capability-only` 的 10 个领域与 47 个 capability 明细，后续把它升级成 `/api/ability-portfolio`（或构建期生成 `public/ability-portfolio.json`）供前端消费。

### 2.2 公共展示面（`#/abilities`）

面向用户/访客，只展示「已发布」的 ability，按领域分组：

- 顶部：领域覆盖条（7/17 已上线）与搜索；空领域在公共页不展示为“能力”，可展示「该领域方案」入口。
- 领域区块：领域名 + 一句话结果 + ability 数量；ability 卡片只露 `label`（结果语言）、一句话说明、成熟度、技能/MCP 摘要、最新 stable 版本。
- 详情：契约（usage/inputs/outputs/verifiers/boundary）、技能与工具清单、版本/通道摘要、真实可复跑证据；隐藏管理按钮（未登录创作者/平台角色不渲染）。
- 不在公共卡片里堆 ops 指标和版本 diff 控件——这些属于管理面。

### 2.3 管理看板（`#/abilities/board` 或 `#/abilities` 内独立 Tab）

面向领域 owner / 平台运营：

- **KPI 卡**：领域覆盖 7/17；ability declared/online 33/33；capability-only 10；solution capabilities 71（59 declared / 12 planned）。
- **17 领域矩阵**：领域 × 状态 × backing × capability 数 × ability 数 × 缺口原因；点击筛选/下钻到该领域 solution 页或构造队列。
- **构造队列**：按状态列 `capability-only`、`declared-not-ready`、`ready-not-published`、`published-not-verified`、`stale/health`；每条带 owner、模式（skill-first / mcp-assisted / workflow-entry）和下一步命令链接。
- **运营摘要**：现有 `AbilityOpsSummary`（版本/挂载/契约/执行）归到管理面；单条 ability 的版本/通道/灰度/生命周期/挂载/授权操作保留在管理面详情抽屉。
- **审计命令**：`node scripts/ability-portfolio-audit.mjs --online <base>` 作为日常/CI 巡检；`--json` 给看板消费。

### 2.4 细分领域 Ability 构造流水线

先按模式分类，避免把 MCP/入口能力硬写成 SKILL 占位：

| 模式 | 适用 | 构造方式 |
| --- | --- | --- |
| **skill-first** | capability 已声明 skills，或 pack 已有对应技能（law-workbench、commitment-market、facet、yizuo-platform） | 把已有技能归到面向结果的 ability；补契约、packBindings、验收 |
| **mcp-assisted** | 能力本体是 MCP/API（marketing、data-ontology、bench、wanxing） | 写一个薄 operator skill 说明“何时调用、调用哪个 MCP、返回如何解释、边界在哪”，manifest 同时声明 mcpServers + 至少一个技能（或演进 gate 支持纯 toolkit ability） |
| **workflow-entry** | 能力本体是工作台/店面入口（ecommerce、serious-social、部分 law-workbench） | ability 包装入口 API/动作面、权限边界与验收样例，不伪造本地 skill |

每个 ability 的构造步骤（统一模板，Fast Sprint 可并行）：

1. **选 capability**：从 `solution.blocks.capabilities[]` 选 `declared` 项，收敛成结果级 ability（一个领域通常 2–5 条；不要把每个 capability/skill 都拆成 ability，也不要让 `planned` 直接转 ability）。
2. **定义 manifest**：在 `web/public/domains.json` 与 `facet/web/public/domains.json` 同时登记：
   - `id`（kebab-case）、`label`/`label_en`、`description`/`description_en`、`audience`；
   - `packId` 且该 pack 在 `backing.packBindings` 中（空 backing 的领域先绑定真实 pack 或定义可解析的入口）；
   - `skills[]`（skill-first/mcp-assisted 至少一个；文件名与目录一致）、`toolkits[]`（MCP/API 工具面）；
   - 契约字段：usage / inputs / outputs / verifiers / boundary，写清“不做什么”。
3. **补技能与证据**：技能放对应 pack/vertical skills 目录（路径通过 `--skills-dir` 传给导入器）；写「触发场景、工作流、输入/输出、不编造/不越权边界、验收样例」；证据文档记下真实命令与输出。
4. **dry-run 与门禁**：
   ```bash
   node scripts/check-domain-abilities.mjs
   node scripts/ability-domain-import.mjs --skills-dir <skills-dir...> --report /tmp/<ability>-import.json
   node scripts/test-ability-domain-import.mjs
   node scripts/ability-portfolio-audit.mjs
   ```
   报告里目标 ability 必须 `status=ready`、`missingSkills=[]`。
5. **发布与线上验收**：`ability-domain-import.mjs --apply`（base `https://facet.finddatatech.cloud`）；用 RBAC `viewer + teamId=finddata` 的 agent 凭证验 `POST /api/abilities/resolve`（body `{"bindings":[{"id":"<id>","range":"1.0.0"}]}`）返回 200。
6. **收口**：更新 `docs/ability-layer.md`、写/勾 change 的 `tasks.md`、跑 `tide-gate-record.mjs` 写 receipt、看板由 receipt 判词推进到 verified；禁止手改 verified。

## 3. 立刻执行：先做「看板 + 第一批 skill-first」

### Phase 0（先落）：Portfolio 看板与审计

- 把 `scripts/ability-portfolio-audit.mjs` 作为确定性审计入口；后续在管理面加 `#/abilities/board`（17 领域矩阵 + 缺口队列 + 构造模式），公共 `#/abilities` 收敛为领域分组的只读产品目录；管理操作收进管理面/抽屉。
- 验收：本地 build + 页面截图；`--online` 审计输出仍为 7 live / 10 capability-only，且 10 个缺口领域全部可见、可下钻到 `#/domains/<id>` 方案页。

### Phase 1：首批 skill-first 领域（用 Tide Fast Sprint 并行，优先复用现有技能）

| 候选 ability | 领域 | 复用现有资产 | 备注 |
| --- | --- | --- | --- |
| `matter-workspace`（先做） | law-workbench | `docs/vertical-packs/skills/legal-case-workflow`、`legal-contract-workflow`、`evidence-card-organizer`（`$HOME/finddata/docs/legal-presets/skills`） | 已有工作台入口与 pack，先补 backing/packBindings |
| `commitment-contract`、`independent-verdict` | commitment-market | `packs/facet-commitment-market/skills/{commitment-contract,independent-verdict}` | solution 已明确 skill 名；补 pack 绑定与契约 |
| `harness-acp-control`、`steward-team-builder` 等 | facet | `packs/facet-guide/skills`、`packs/facet-steward-team/skills` | 内部平台能力，按对外可见性决定是否上公共目录 |

每批拆分一条 story/ability（只新增各自技能目录与证据文档），由 Tide Fast Sprint `maxItems=4`、18 槽并行；所有发布与 resolve 验收在集成后统一跑，避免并行工作包争用线上状态。

### Phase 2：MCP-first 领域（marketing / data-ontology / bench）

先确认 MCP 工具面可实测（`market-public`、`marketing-signals`、`zhiyantai` 等），为每个结果级 ability 写薄 operator skill + 契约 + 证据；无真实回执的 capability 保持 `planned`，不强行上线。

### Phase 3：workflow-entry / 平台领域（ecommerce / serious-social / wanxing / yizuo-platform / facet 剩余）

以入口 API 与可复跑金样本为主；需要登录或凭据的能力如实标注 `access` 与边界，不把“surface-only”写成已验证 ability。

## 4. 判定标准（避免再次“看起来很多、实际没建完”）

- 一个细分领域算“覆盖”，至少要有 1 条 `published + resolve 200 + gate receipt pass` 的 ability；`capability-only` 不算覆盖。
- 一个 ability 算“完成”，必须满足：`domains.json` 声明 + 有效 `packId` 绑定 + 技能/MCP 可解析 + 导入器 dry-run ready + 线上 apply + resolve 200 + 证据文档 + gate receipt；只写文档或只上页面不算完成。
- 看板上任何 `capability-only` 领域都必须显示缺口原因（没有 declared capability / 有 declared 未构造 / backing 未绑定）；`planned` 只能进 backlog，不能进入“已建设”的分母。
- 公共展示只展示已发布 ability 与真实成熟度；管理看板才显示未发布、待补和操作按钮。

## 5. Batch 1 落地结果（2026-12-30）

- **看板/展示面**：`#/abilities` 顶部增加「能力建设看板」入口，原有 `AbilityOpsSummary` 从公共目录移到看板；新增 `#/abilities/board`（facet 为 `#/abilities/board`）展示 17 领域覆盖矩阵、状态/模式筛选、capability-only 卡片的领域方案入口与运营摘要。数据来自 `web/public/ability-portfolio.json`（`facet/web/public/ability-portfolio.json` 同步）+ `/domains.json` + 线上 `/api/abilities`；重新生成快照：`node scripts/ability-portfolio-audit.mjs --write`。
- **线上 ability（4 条新增，在线总数 33→37，覆盖领域 7→10）**：
  - `law-workbench`：`matter-workspace@1.0.0`（digest `5f13698b4b590601db3ace63e7e5a3ce7818f8a6b9ea533082b13cfbf057c3a5`），绑定公开 pack `识律 · 法律工作台`（`G9yCxgu9RYC1MeR-Ci500g`），复用 `civil-nine-step-workflow`、`contract-review-cn`、`evidence-card-organizer`、`format-conversion-elementized`，dry-run ready → 线上 201 → resolve 200。
  - `commitment-market`：新建并发布公开 pack `承诺市场工作台`（`lQMUm4COSGNONDeAnOZ3ig` v1，含 `commitment-contract`、`independent-verdict` 两个技能）；发布 `commitment-contract@1.0.0`（digest `53875cd2f3d4a5880aeb76eb628f0d7f85998b786593a43d2af3f269a311d8a2`）与 `independent-verdict@1.0.0`（digest `39d78a378b52c2ce9368d6909a0b7be7e4f25d3ba43985816a828ddca3e63e43`），均 dry-run ready → 线上 201 → resolve 200。
  - `facet`：把 `backing` 从 `千面工作台` 修正为公开 pack `FACET 工作台`（`0RdQE184anPUaMhIvFwndA`）；发布 `market-supply@1.0.0`（digest `ce7bd0260eabc4a9999ac80fc717c4d258e4c86053891cebb143c74076b3ae13`），复用 `facet-browse-guidance`、`facet-install-guidance`、`facet-market-publishing` 与 toolkit `market-ops`，dry-run ready → 线上 201 → resolve 200。
- **当前审计（`node scripts/ability-portfolio-audit.mjs --online https://facet.finddatatech.cloud`）**：17 领域 / **10 live** / **7 capability-only** / 0 blank；abilities declared 37 / online 37；剩余 7 个待建设领域的 solution capabilities 为 **30**（25 declared / 5 planned）；逐一缺口仍见看板卡片。
- **证据与验收命令**：见 `docs/ability-portfolio/evidence-batch1-20261230.md`；前端本地验证：`npm --prefix web run typecheck`、`npm --prefix web run build`、独立预览页 Playwright 检查 17 张领域卡、0 console/page error（截图 `/tmp/ability-portfolio-board.png`）。线上 `#/abilities/board` 与 domains.json 的新增 ability 在部署后复核。

## 6. 看板口径修正：为什么 7 个领域 Ability 显示为 0（2026-12-30）

- **不是数据丢失**：`data-ontology`、`serious-social`、`bench`、`marketing`、`wanxing`、`yizuo-platform`、`ecommerce` 在蓝图中分别登记了 5 / 4 / 3 / 5 / 4 / 6 / 3 项方案能力（合计 30 项，25 declared / 5 planned），但尚未构造并发布任何版本化 Ability；线上 `/api/abilities` 37 条与 `/domains.json` 的 37 条声明一一对应，没有缺失。
- **看板修正**：卡片把两列明确为「方案能力（蓝图）」与「已构造 Ability（线上 / 声明）」；0 Ability 的领域不再显示容易误解的 `0 / 0 声明`，改为「未构造 · 蓝图 N 项待落地」；`serious-text` 这类直接以 Ability 提供、未登记蓝图方案的领域显示「未登记（直接以 Ability 提供）」而不是 `0 已声明 0 / 规划 0`；页面顶部新增 7 个 0-Ability 领域的解释条并列出领域名。
- **backing 计数修正**：`wanxing`、`yizuo-platform` 的 `backing.packs` 有真实 pack（「万星运行台」「学习与技能工作台」）但无结构化 `packBindings`，旧审计与看板显示成 `pack/0`；审计脚本与看板改为两者取其一存在计数，现为 `pack/1`。

## 7. Batch 2 落地结果：7 个 capability-only 领域全部完成转换（2026-12-30）

- **结果**：7 个领域各发布 1 个公开工作台 pack（共 7 个 pack），构造并发布 **12 条** versioned ability（均 `@1.0.0`）。线上 `/api/abilities` 从 37 → **49**，覆盖领域从 10/17 → **17/17**。
- **领域 / pack / ability**：
  - `data-ontology` → 数据本体工作台（`8b7pwPfqEjyXk4VkzZAvfQ`）→ `ontology-entity-query@1.0.0`、`legal-kg-citation-trace@1.0.0`
  - `serious-social` → 智语 · 同场分身工作台（`UMS1dhAD6eeFe4HEkZf9kQ`）→ `zhiyu-coattend-room@1.0.0`、`zhiyu-bridge-guest@1.0.0`
  - `bench` → 知验台评测工作台（`ffhc7HMhtG7sDBXJvg5elQ`）→ `bench-eval-query@1.0.0`
  - `marketing` → 营销信号与落地页工作台（`eAsx-RYwIdUGWG2Pufz0dA`）→ `marketing-landing-catalog@1.0.0`、`marketing-signal-watch@1.0.0`
  - `wanxing` → 万星 · 云端运行工作台（`z63scmeO7gW0JqkCDaxh8A`）→ `wanxing-declare-run@1.0.0`、`wanxing-control-plane@1.0.0`
  - `yizuo-platform` → 壹座 · 建队与验收工作台（`L7xkQ1zHY5XnMHdtw9Dcgg`）→ `base-workspace-assembly@1.0.0`、`base-story-acceptance@1.0.0`
  - `ecommerce` → 电商店面工作台（`hvOuQgfSFZzJWYeUHkOxPQ`）→ `ecommerce-storefront-catalog@1.0.0`
- **映射原则**：7 个领域原有的 25 条 declared solution capabilities 全部映射到上述 12 条 ability（1 条 ability 可覆盖多条 closely coupled capability）；5 条 planned capabilities（data-ontology 2、bench 1、marketing 2）仍保留为规划，不冒充已交付。
- **发布实证**：7 个 pack `validate valid` → `POST /api/packs` 创建 v1；12 条 ability 导入器 dry-run `ready 12 / blocked 0 / missingSkills 0` → 线上 apply **12 × 201** → RBAC viewer resolve **12 × 200 ok:true**；`node scripts/ability-portfolio-audit.mjs --online https://facet.finddatatech.cloud` 输出 **17 domains · 17 live · 0 capability-only · 0 blank**，abilities declared=49 / online=49。
- **看板**：卡片的「方案能力（蓝图）」与「已构造 Ability」现所有领域均有实际数值；原 7 个 0-Ability 领域从「未构造」变为 live；原 `wanxing`/`yizuo-platform` 的 `pack/0` 修正为 `pack/1`（新工作台 pack）。
- **边界**：本次完成的是「蓝图 capability → 版本化 ability → 可解析」的发布闭环；12 条 skill 中个别领域（万星 control plane、壹座 workspace/story、智语房间/访客、知验台 pipeline）缺已注册 MCP 工具或实跑回执，skill 已明确返回 `blocked`/`unverified` 语义，端到端调用证据列为后续 test-evidence，不把 resolve 200 当作业务实跑验收。
- **生产部署实证**：`gitee/main 7430569a98` → 公开快照 `6daf338` → `facet-image` run `52615253534` success → relay `OK` → CCR digest `sha256:3848bf24…` → 部署仓 `921be706` 滚 `facet-6daf338` 并同步 `domains-catalog` ConfigMap → ArgoCD sync，`deploy/facet` 1/1 Ready；线上 `/api/ability-catalog` `domains=17 / packs=23 / abilities=49 / issues=0`，`#/abilities/board` 实测 `17 / 17`、`49 / 49`、`0 domains pending`。唯一遗留为原有 `video-creation` backing 展示名简繁不一致（不影响 ability）。
- **证据文档**：`docs/ability-portfolio/evidence-batch2-20261230.md`。

## 8. Batch 3：未分配 skills 清零与 Ability 细粒度化（2026-12-30）

- **结果**：新增 **8 条** versioned ability（`@1.0.0`，复用既有公开 pack 的 skills，无占位技能），线上 abilities **49 → 57**；`/api/ability-catalog` 的 `unassigned_skills` 从 **22 → 0**。
- **law-workbench**：`1 → 5` 条 Ability ——新增 `review-table-provenance`、`deliverable-export`、`batch-review`、`vertical-packs`；5 条 declared capability 各有独立 Ability，18 个 skills 全部覆盖（含此前 14 个未归属 skills）。
- **facet**：`1 → 5` 条 Ability ——新增 `facet-pack-recommend`、`facet-pack-forge`、`facet-pack-acceptance`、`facet-gateway-operations`；FACET 工作台 11 个 skills 全部覆盖（含此前 8 个未归属 skills）。
- **发布实证**：importer dry-run 8 ready / 0 blocked / 0 missing；线上 apply 8 × 201；RBAC viewer resolve 8 × 200 `ok:true`。
- **边界**：这是把既有 pack skills 编排成更细颗粒度 Ability（非新增工具实现）；planning 的 12 条 solution capability 仍未冒充已交付；更进一步的领域能力拆分（如 facet 平台 6 项 declared capability、其他聚合能力）留待后续批次。
- **证据文档**：`docs/ability-portfolio/evidence-batch3-20261230.md`。

## 9. Batch 4：全局能力总账、能力域解耦绑定与 RBAC 授权门（2026-12-30）

- **模型修正**：`domains.json` 不再把 Ability 内嵌在能力域里；顶层新增 `abilityCatalog`（全局唯一 Ability 集合）与 `domainBindings`（能力域↔Ability 多对多绑定，`relation=owns/calls/planned`）。前后端与审计脚本通过 hydration 兼容旧视图；共享 Ability 只存一份，`summary.abilities` 是去重后的全局数量，`summary.bindings` 单独计绑定数。
- **唯一资产盘点修正**：`/api/ability-catalog`（`schema_version: 2`）的 `summary.skills/toolkits/packs` 改为去重计数，旧引用次数求和保留在 `summary.refs`；新增 `/api/ability-inventory` 跨公开 packs 盘点唯一 skills、toolkits、MCP servers/tools、dashboards、packs 及 Ability 覆盖率（`buildAbilityInventory`，统一经 `normalizeToolkits` / `normalizeDashboardDeclarations` 解析，兼容数据侧 dashboard toolkit 特殊声明）。动态的 RBAC 策略/决策、MCP 目录、skills catalog 仍走 `/api/infra/overview` 等运行时读面，不塞进 262KB 限制的 domains-catalog ConfigMap。
- **看板**：`#/abilities/board` 新增「能力资产总账」区块，展示全局 Ability/绑定、唯一 Skills/Toolkits 与覆盖率、公开 Packs（含看板数）、MCP 服务/工具、看板声明；明确 RBAC 是 Ability 与智能体之间的授权门，不计入 Ability 数量。`/abilities` 与领域详情继续正常展示 hydration 后的 Ability。
- **RBAC 与看板/工作台模型**：完整对象模型、两层授权门（挂载门 + 执行门）、角色模板（viewer/reviewer/approver/admin + agent 收窄绑定）、看板/工作台权限与「每用户独特工作台=个人组合层而非复制 Ability」的设计见 `docs/capability-inventory-and-rbac-gate.md`。角色模板/看板资源命名与个人工作台持久化列为下一批运行时接入项，本批先固化数据模型、API 口径与可见面。
- **验证**：见 `docs/ability-portfolio/evidence-batch4-20261230.md`。


## 9. Batch 5–7：看板 RBAC、个人工作台与资产覆盖收口（2026-12-30）

- **总账**：Ability **64** / binding **64**（新增 7 条 Ability：`data-source-discovery`、`literature-evidence-search`、`investment-committee-workflow`、`content-studio-artifacts`、`video-content-team`、`content-production-team`、`website-content-team`；覆盖 skill 必须归属于该 Ability 声明的 pack，跨 pack 的 skill 不再挂在原 Ability 上）；公开 packs 48 个，唯一 skills 249（覆盖 211 / 非 Ability 资产 24 / 排除 14 / 缺口 0），唯一 toolkits 18（覆盖 18 / 缺口 0）。`ability-coverage.json` 与 `#/abilities/board` 看板共同展示分类和缺口；RBAC 仍不计入 Ability 数量。
- **看板权限**：看板是 RBAC 复合资源。挂载门过滤 `/api/dashboards` 与静态看板路由；`POST /api/dashboards/authorize` 对看板入口与每个 widget 的 `ability:<id> call` 分别裁决，入口权限不传递给组件。
- **角色模板**：viewer / reviewer / approver / admin 四档模板 + 显式角色绑定，落 PG `rbac_role_templates` / `rbac_role_assignments` 并提供 API 与 `#/rbac` 可见面展示；管理写接口仅平台管理员可调。
- **个人工作台**：`#/workbench`（API `/api/workbench*`）按用户隔离保存可引用 Ability、看板引用、布局与选中项，带不可变版本历史、恢复、事件记录与发布团队模板；个人编辑与团队发布拆权，发布默认拒绝并仅管理员/approver 放行。
