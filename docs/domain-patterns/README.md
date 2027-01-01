# 领域范式（Domain Pattern）设计

> 状态：2027-01-01 已落地（6 套范式 `status: active`：5 套业务范式现行为 0.5.0，纳入 Ability 组装范式；新增 `orchestration-solution@1.0.0` 领域编排解决模式；0.1.0–0.4.0 历史版本保留；17 个领域全部 pin 0.5.0、0 豁免；构造器、编排巡检、门禁、模块证据与 18 槽 ACP 规划均已进仓）
> 定位：**领域构筑与维护方法的正式设计**。领域蓝图回答“这个领域要什么”，领域范式回答“这一类领域怎么造、怎么维护、怎么随版本升级”；二者分离，各自版本化。
> 机器可读对象：本目录 `patterns/<id>@<version>.yaml`（6 套范式 × 多版本，共 26 个版本）、`domain-pattern-map.yaml`（17 个领域 → 范式对照）、`platform-capabilities.yaml`（平台能力注册表：`1.2.0`，21 项平台能力 / 29 个登记实现 / 79 个导出符号）。

## 1. 为什么要拆出“范式”这一层

现状里，一个领域的构筑规则散落在多处：`product-blueprints/<domain>.yaml`、`web/public/domains.json`、`objects/instances/<domain>-solution/instance.json`（模板 pin）、`scripts/check-domain-*.mjs`、`scripts/domain-docs-patrol.mjs`、各自的 story 探针。结果是：

- 规则变化（例如前端页面结构、Ability 域划分、验收门）没有单一对象可改，只能逐域找缺口、逐处补；
- 新领域开题靠记忆和抄旧领域，容易缺模块、缺验收；
- 领域之间差异大，用一套通用规范要么过宽（约束不到关键处）要么过窄（套不进不同形态）。

因此分三层：

| 层 | 回答的问题 | 载体 | 变动频率 |
|---|---|---|---|
| **领域蓝图（What）** | 这个领域要什么：愿景、角色、目标、范围、能力清单、现状依据 | `product-blueprints/<domain>.yaml`、`web/public/domains.json`、solution 文档 | 随业务演进 |
| **领域范式（How）** | 这一类领域按什么模式造：大模块、前端代码构建原则、Ability 分域与契约、数据接入、验收门、巡检项、版本迁移 | `docs/domain-patterns/patterns/<id>@<version>.yaml`（本目录，多版本并存） | 随方法论演进，独立版本 |
| **构造器（Apply）** | 吃进「蓝图 + 范式版本 + 项目现状」，算差异并补齐/改写实现、出验收与覆盖报告 | `lib/domain-pattern.js`、`scripts/domain-pattern.mjs`（已落地 v1：pin 补登/升级/迁移、plan/verify/diff） | 工具本身 |

**核心约定**：领域蓝图用一行 `pattern: <范式id>@<版本>` 声明自己按哪套范式、哪个版本构建。改范式或升级版本 = 一次显式迁移，而不是到处手改。

## 2. 范式对象（domain-pattern/v1）字段

每套范式是一个可版本化的对象，字段固定为 8 组：

1. **身份**：`id`、`version`（语义化版本）、`status`（draft / active / deprecated）、`updated`、`changelog`；
2. **适用范围**：`applies_when`——什么形态的领域该选它；
3. **蓝图要求**：`blueprint_requires`——用这套范式的领域，蓝图必须写清的项；
4. **要造哪些东西**：`modules`——大模块、目录、路由、注册点、配置、数据、测试，每项标注 `kind`：
   - `scaffold`：构造器自动生成缺失骨架；
   - `generated`：受管文件，规则变化时由构造器整份重写（文件头带生成标记）；
   - `editable`：留给人或智能体填的业务内容，构造器只建占位与校验；
5. **怎么实现**：`frontend`（页面类型、组件原则、路由、多语言）、`abilities`（Ability 域划分、契约字段、生命周期门、权限与配额）、`data_integration`（数据源/MCP/连接器接入方式、schema、环境变量）；
6. **怎么验收和巡检**：`verification`（验收门与样例证据；可选 `check` 声明式规则，支持 `keyword-ready`（含 keywords/match/orKeywords/requireAcceptance/title/passLabel/gapLabel）、`freshness`、`ready-acceptance-min`、`ready-acceptance-complete`、`domain-entry-reachable`、`surface-copy-fact`、`platform-bindings`（检查 `required` 能力列表均有已实现模块的绑定证据）；声明了 `check` 就按规则通用评估，不再需要为新范式写代码；现有 5 套范式 0.3.0 已全部声明 `check` 且包含 `platform-bindings` 门（0.2.0/0.1.0 保留历史版本）、`patrol`（巡检项与缺口上报方式）；
7. **版本迁移**：`migrations`——旧版本到新版本的自动改法、需人工决策项；
8. **平台能力绑定**：`platform_bindings`（`schema: platform-bindings/v1`）声明该范式绑定哪些平台自带能力：`required` 条目 `{capability, purpose}`、`conditional` 条目 `{capability, when, purpose}`、`forbidden_reimplementations` 列出禁止自建的通用能力（如自建凭据存储、通知通道、绕过权限裁决、通用账本等）；`modules[].uses` 必须引用已声明的能力；平台能力本体登记在 `platform-capabilities.yaml`（`platform-capabilities/v1`），记录每项能力的 owner、用途、权威实现文件与必须存在的导出符号；范式只能引用注册表里已登记的能力；模块实现证据 `implementation.json` 的 `platform_bindings` 与 `platform-bindings` 验收门配合，要求 `required` 能力全部由已实现模块提供真实证据，且证据路径必须指向该能力在注册表中的权威实现（0.3.0 起强制）。

### 0.4.0 领域编排解决模式（orchestration-solution@1.0.0）

6 个编排模块 `goal-contract` / `packet-partition` / `acp-parallel-dispatch` / `verification-bindings` / `narrative-memory` / `self-iteration` 被全部 5 套 0.4.0 业务范式通过 `orchestration_bindings` 挂接，声明四条编排验门：`orchestration-bindings`（7 项平台编排能力）、`orchestration-story-ready`（≥3 条完整 Given/When/Then 的 ready 长程编排故事）、`verification-bindings`（≥2 条场景级 `verification/bindings/<domain>.yaml` 绑定）、`solution-iteration`（solution-design 实例与巡检口径）。新增 4 种声明式 check kind：`orchestration-bindings` / `long-horizon-ready` / `verification-bindings-coverage` / `solution-instance-healthy`。

Tide 侧新增 `modes/orchestration-solution/mode.json`（extends `pattern-shaping`，四阶段 plan/implement/verify/land，沿用 `batch-ci-release@1` 治理模板），确定性内核为 `lib/domain-orchestration.js` + `scripts/domain-orchestration.mjs`（`verify --all --strict` / `verify --domain` / `plan --domain` / `bindings`），单测 `lib/domain-orchestration.test.mjs`，CI 门禁 `npm run check:domain-patterns:suite` 同步接入。

### 版本与 pin 规则

- 领域蓝图声明 `pattern: <id>@<version>`；不同领域可钉不同范式、不同版本，同一范式允许多版本并行；
- 范式改版走“新版本 + 迁移说明”，不原地改已发布版本；`status: deprecated` 的版本只保留迁移窗口；
- 领域换范式（如从展示入口型升级为检索目录型）按一次迁移处理：构造器出差异清单、补齐/改写受管产物、列人工决策项；
- 个别项不适用时可声明豁免，带期限，不允许无理由跳过：领域整条豁免在 `domain-pattern-map.yaml` 的领域条目上写 `exempt: {reason, owner, expiresAt}`，过期由校验门报 `MAP_EXEMPTION_EXPIRED`；单个验门或模块条目不适用时在同一领域条目写 `exemptions: [{item, reason, owner, expiresAt}]`，校验重复/期限（`MAP_ITEM_EXEMPTION_INVALID` / `MAP_ITEM_EXEMPTION_DUPLICATE` / `MAP_ITEM_EXEMPTION_EXPIRED`，未知 item 报 `MAP_ITEM_EXEMPTION_UNKNOWN` warning），`verify` 会把对应门标为 `exempt` 并计入 `ok`（保留 `originalStatus` 与豁免说明）。

## 3. 首批 5 套业务范式 + 1 套编排解决模式

| 范式 id | 一句话 | 适用领域 | 必有大模块 | 验收重点 |
|---|---|---|---|---|
| `retrieval-catalog` 检索目录型 | 把一类数据查得到、看得清、知道来源 | 法律检索、政务、教育、素材目录 | 数据面（搜索/详情/列表）、检索页+详情页、来源与许可展示、订阅等写入口（可选）、新鲜度证据 | 真实查询样例、来源可追溯、空结果与通道故障分开报 |
| `analysis-workbench` 分析决策型 | 数据进、可复核的结论出 | 投研、营销、商业分析、评测台 | 数据源与 schema、可复核计算/分析 Ability、工作台页面（图表/报告）、结论与依据、评审校准 | 可复核样例、基准/校准证据 |
| `execution-tooling` 执行工具型 | 输入 → 动作 → 产物，带权限与回执 | 文档处理、编码工作区、视频生成 | 动作契约、执行器、审批/沙箱、配额、产物存储、执行回执与失败回滚 | 端到端真跑通、失败与回滚路径 |
| `transaction-fulfillment` 交易履约型 | 有实体、有状态机、有对账 | ERP、电商、证券交易、承诺市场 | 实体与订单状态机、外部渠道适配、幂等与账本、售后/退款、风控 | 状态机测试、对账、幂等 |
| `surface-entry` 展示入口型 | 轻入口、能力清单、口径一致 | 目前 surface-only 的入口类领域 | 入口页/能力清单、外链与状态、统一文案口径 | 链接真实可达、口径与事实一致 |

0.3.0 平台能力绑定要点：`analysis-workbench` / `retrieval-catalog` / `transaction-fulfillment` 必备 `connector-ability`、`credential-resolve`、`ability-runtime`、`ability-contract`、`ability-manifest`、`rbac-decision`、`artifact-ledger`、`ability-i18n`（`analysis-workbench` / `retrieval-catalog` 另含条件绑定 `notification-router`、`usage-attribution`，`transaction-fulfillment` 另含 `notification-router`、`usage-attribution`、`audit-trail`）；`execution-tooling` 还必备 `goal-loop`、`notification-router`、`usage-attribution`；`surface-entry` 绑定 `ability-store`、`ability-manifest`、`artifact-ledger`、`ability-i18n`（条件绑定 `notification-router`）。具体模块 `uses` 与禁止重造清单见各 `patterns/<id>@0.3.0.yaml`。

每套的完整字段见 `patterns/<id>@<version>.yaml`。

### 2027-01-01 范式要求：Ability 组装范式（跨领域，重大变更）

用户 2027-01-01 裁决：**Ability 从“只有后端契约”调整为“平台级、可版本化、可装配能力包”**，
可带 `contract`（必须）+ `toolkit` / `components` / `dashboards`（可选）；会议、Chat 等横向能力
归平台 Ability，多个 pack 只按 `abilityId + 版本范围`语义引用并由宿主注入主题/i18n/鉴权/租户/路由，
禁止产品线私有复制。这是范式级要求：下一轮 5 套业务范式 `0.5.0` 必须包含该要求，并通过既有
`domain-pattern` 版本迁移链路逐域升级 17 个领域的 blueprint pin；迁移前新增或修改的 Ability / pack /
dashboard 立即遵循。完整检查项、0.5.0 迁移方向与 `meeting` / `chat` 首样板见
`ability-composition-requirement.md`，裁决见 `docs/adr/0038-ability-delivers-contract-toolkit-components-dashboard-kit.md`。

## 4. 领域 → 范式首版对照

取自 `web/public/domains.json` 当前 17 个领域；这是**首版建议**，试点校验后可调（换范式走迁移，不是硬绑定）。

| 领域 | 线 | 现状 | 首版范式 |
|---|---|---|---|
| `serious-text` | lex | clickable | retrieval-catalog 检索目录型 |
| `law-workbench` | lex | clickable | analysis-workbench 分析决策型 |
| `data-ontology` | lex | clickable | analysis-workbench 分析决策型 |
| `serious-social` | lex | surface-only | surface-entry 展示入口型 |
| `bench` | lex | clickable | analysis-workbench 分析决策型 |
| `investment-research` | wire | surface-only | analysis-workbench 分析决策型 |
| `securities-trading` | wire | surface-only | transaction-fulfillment 交易履约型 |
| `gov-politics` | wire | surface-only | retrieval-catalog 检索目录型 |
| `marketing` | wire | surface-only | analysis-workbench 分析决策型 |
| `education` | wire | surface-only | retrieval-catalog 检索目录型 |
| `facet` | facet | surface-only | surface-entry 展示入口型 |
| `commitment-market` | facet | surface-only | transaction-fulfillment 交易履约型 |
| `video-creation` | constellation | surface-only | execution-tooling 执行工具型 |
| `wanxing` | constellation | surface-only | surface-entry 展示入口型 |
| `yizuo-platform` | base | surface-only | surface-entry 展示入口型 |
| `erp` | erp | surface-only | transaction-fulfillment 交易履约型 |
| `ecommerce` | erp | surface-only | transaction-fulfillment 交易履约型 |

说明：`surface-only` 是当前实现状态，不等于最终形态——例如 `education`、`investment-research` 现状是展示入口，选定目标范式后由构造器列出补齐项，逐步迁移到对应范式。

## 5. 构造器：已落地的 v1 范围

代码在 `lib/domain-pattern.js`（纯函数、无网络/模型调用）+ `scripts/domain-pattern.mjs`（CLI）。v1 管住的是**范式契约与 pin 生命周期**，不是业务代码生成器：

1. **`plan`**：读入领域蓝图（含 `pattern: id@version`）、对应范式对象、对照表与项目现状（solution 实例/refs、domains.json 条目、故事验收），输出结构化 items/actions/decisions：缺 pin、落后版本、对照表 drift/可迁移、蓝图必填与故事验收问题、solution 实例与 refs 断链、draft 故事清单；豁免领域不生成 pin 动作。
2. **`apply`**（默认 dry-run，`--write` 才落盘）：
   - 缺 pin：插入 `pattern:`，`version` +1、`updated` 改为执行日、`history` 顶部补一条带日期记录；
   - 落后 pin（`--upgrade`）：按同范式最新版本同步改蓝图与对照表，同样抬 version/updated/history；
   - 换范式（`--migrate`）：对照表已切到新范式 id 时，按对照表迁移蓝图 pin（允许跨 id，不改对照表）；
   - 不带对应开关时只出计划，不覆盖已有 pin；跨范式升级、未知版本或找不到目标 pattern 行时明确拒绝/报错；
   - `--scaffold` 在同一次 apply 里串联模块骨架：pin 写入/升级后立即按新范式补缺与重写受管 `generated` 文件（缺的补上、旧版本标记的受管文件直接改写），一次命令完成“范式升级 + 领域自动重构”；不带 `--write` 只出计划，并按目标新版范式预览将重写的受管文件；
   - 升级时读取目标范式 `migrations` 中 `from`/`to` 匹配的版本迁移步骤（`steps`）放进 `plan.migrations` / `apply.migrations` 与 decisions，跨范式迁移声明（`to`/`rule`）一并由校验门验证；
   - `apply --all` 对全部非豁免领域批量执行（豁免领域跳过）。
3. **`verify`**：按范式 `verification` 门逐项评估（门上有声明式 `check` 时优先按通用规则评估，否则走该范式内置评估器），输出每门 pass/gap/pending/exempt + 证据说明、故事状态汇总、openGaps；同时核对范式 `modules[]` 对应的模块文件是否齐备（`moduleFiles`：missing/stale/blocked/exempt，纳入 `ok` 与 openGaps，模块条目豁免按 item 级豁免生效）并统计实现就绪度（`pending`/`implemented`：优先读模块目录的 `implementation.json`（`status: "implemented"` 且 `evidence` 非空才算实现，不受受管 manifest 重写影响），否则占位 README 仍有未勾选产出物或受管 manifest 仍 `"status": "pending"` 记为 pending；就绪度只如实上报，不冒充结构门 pass，也不阻断结构门）；`verify --all` 输出 17 领域组合视图与门禁计数（含 `gateExempt`、`moduleGap/moduleMissing/moduleStale/moduleBlocked`、`modulePending/moduleImplemented`）；未知门返回 pending，缺 ready 证据的如实报 gap，不伪造 pass。
4. **`diff`**：对比同范式两个版本的各节 added/removed/changed/unchanged；`diff --domain <id>` 直接对比领域 pin 与最新版本。
5. **受管生成文件契约**：`buildGeneratedHeader` / `parseGeneratedMarker` / `checkManagedWrite` / `renderManagedFile` 定义 `generated` 文件首行标记 `// @generated-by: domain-pattern/<patternId>@<version> module=<moduleId>`；写保护规则是只允许创建新文件或重写同 pattern/module 的受管文件，手写文件与归属其他模块的文件一律拒绝覆盖；`scaffold/editable` 已存在时不覆盖。
6. **`scaffold`（模块级补缺 + 范式契约物化）**：吃蓝图 pin + 范式 `modules[]`，为每个模块规划/落盘 `domains/<domain>/pattern-modules/<patternId>/<moduleId>/` 下的受管文件：`scaffold` / `editable` 模块创建 `README.md` 占位（含责任与产出物 checklist，已存在不覆盖），`generated` 模块创建/重写带标记的 `manifest.mjs`（`status: "pending"`，按 `checkManagedWrite` 校验归属后整份重写）；同时把范式其余“怎么造”的部分（`frontend` / `abilities` / `data_integration` / `platform_bindings` / `verification` / `patrol` / `migrations` / `blueprint_requires`）物化为同目录下的受管 `contract.mjs`（`@generated-by: domain-pattern/<id>@<version> module=_contract`，结构 `domain-pattern-contract/v1`），范式改版时由构造器整份重写，`verify` 把契约缺失/陈旧/被拒也报 gap；支持 `--domain <id>` 与 `--all`（豁免领域跳过），默认 dry-run、`--write` 才落盘；`apply --upgrade --scaffold` 的 dry-run 会按目标新版范式预览将重写的受管文件。
7. **`gaps`（缺口待办）**：`gaps` 汇总 `verify --all` 的未过门领域/门与证据说明；`gaps --enqueue` 按领域幂等生成 `openspec/changes/domain-pattern-gates-<domain>/`（proposal + tasks，列出缺口、补 ready 故事与带日期回执、按需带期限豁免、复验与严格门禁），`--dry-run` 只预览；已有目录不覆盖，不自动改蓝图或伪造 pass。

**平台能力注册表（`platform-capabilities.yaml`）**：作为平台能力单一口径来源，`validatePlatformCapabilities` 校验 schema、能力条目字段、实现路径存在（目录支持 `index.js`/`index.mjs`）与导出符号真实存在；`validateDomainPatterns` 把注册表校验纳入总门禁并拒绝范式引用未登记能力；模块 `implementation.json` 的每条 `platform_bindings` 证据必须有至少一条 `path:` 指向对应能力的权威实现路径，否则模块判 `stale`、`platform-bindings` 验收门报 gap，巡检项 `platformBindingsValid` 为 false。`npm run check:platform-capabilities` 可单独执行注册表校验。

**模块实现状态**：`scaffold` 只生成模块占位与受管清单，不伪造通过证据；`verify` 以 `moduleFiles.pending/implemented` 区分“骨架已落盘”与“模块已实现”。2026-12-31 已为 15 个已 pin 领域全部 67 个模块补齐 `implementation.json` 实现证据（指向本仓真实实现/测试、兄弟产品仓入口与领域实例，或 blueprint ready 故事），并为每个模块补齐 `platform_bindings` 绑定证据（capability → 对应平台实现文件 `path:lib/...`），当前 `module-pending=0 module-implemented=67`；后续新增模块仍应按同一证据格式登记，不伪造实现。

`implementation.json` 证据条目约定：`path:<repo-relative-path>`（本仓文件，必须存在，`verify`/巡检会校验）、`external:<sibling-path>`（兄弟产品仓入口或仅私有快照存在的探测脚本，CI 不要求存在）、`story:<blueprint-story-id>`（蓝图 ready 故事）。可选 `checks: [command]` 为模块可复跑的验证命令：`node scripts/check-domain-pattern-modules.mjs` 校验所有证据形状与本地路径，加 `--run` 去重复跑全部 `checks`（任一失败即判该模块不 ok 并退出非 0）；`npm run check:platform-capabilities` 单独校验平台能力注册表；`npm run check:domain-patterns:suite` 串起严格门 + 平台能力注册表校验 + 模块证据巡检 `--run` + 领域范式 61 条测试，`.github/workflows/ci.yml` 的 gates job 已接入同一条门禁。

## 6. 与现有机制的衔接

- 领域蓝图：`product-blueprints/<domain>.yaml`（15 个领域已声明 `pattern`，2 个领域在对照表带期限豁免）；
- 领域源数据：`web/public/domains.json`（17 域清单，`line`/`state`）；
- 领域 solution 模板 pin：`objects/instances/<domain>-solution/instance.json`（`doc-capability-solution@1.1.0`；历史目录名经 `findSolutionInstance` 按 `domain` 匹配）；
- 巡检与检查：`scripts/domain-docs-patrol.mjs`、`scripts/check-domain-patterns.mjs`、`scripts/check-domain-documents.mjs`、`scripts/check-domain-abilities.mjs`、`scripts/check-domain-access.mjs`、`scripts/check-domains-no-private-paths.mjs`；
- 闭环文档：`docs/domain-solution-iteration.md`（巡检 → Tide change → solution-design → 复验）。

## 7. 范式怎么维护和演进

- 范式对象与领域蓝图一样进仓库评审，改版记 `changelog`（校验要求最新条目 version 等于顶层 version，且 module/gate id 不重复）；
- 升级流程：新版本草案 → 金域试点通过 → `diff --domain <id>` 看影响面 → `apply --domain <id> --write --upgrade`（或 `apply --all --write --upgrade`）升 pin 并补 history → `verify --domain <id>` 复验 → `domain-docs-patrol --strict` 确认无落后；
- 各领域是否跟上某版本由巡检输出“版本落后清单”（`domain-docs-patrol` 的 `patternLag` 与 `check-domain-patterns --strict`），不靠人记；
- 换范式：先在 `domain-pattern-map.yaml` 把该领域切到新范式 pin，再 `apply --domain <id> --write --migrate` 迁移蓝图 pin。

## 8. 落地进度

1. ✅ 设计 + 5 套范式（现 `status: active`，含 `changelog`；0.2.0 已发布声明式验门并保留 0.1.0 版本）+ 17 领域对照表落仓；
2. ✅ 范式对象 schema 校验（changelog/唯一 id/各节必填/废弃版本告警）与蓝图 `pattern` pin 门禁；
3. ✅ 试点 `education`（retrieval-catalog）、`investment-research`（analysis-workbench）跑通 `plan/apply/verify`，并铺开到全部非豁免领域（15 pin + 2 带期限豁免）；
4. ✅ `domain-docs-patrol` 接入版本落后巡检与升级 change enqueue；`check-domain-patterns --strict` 对未 pin 或落后均失败；
5. ✅ 构造器补齐 `verify --all`、`apply --all`、`--upgrade`、`--migrate`、`diff`、item 级豁免与受管生成文件写保护契约；§9 原四项未决问题全部形成 v1 决策；
6. ✅ 新增 `scaffold` 模块补缺：按 `modules[].kind` 生成/重写 `domains/<domain>/pattern-modules/...` 占位与受管 `manifest.mjs`，支持 dry-run、`--write`、`--domain`、`--all`；全量 dry-run 当前规划 67 个模块文件、0 blocked；
7. ✅ 新增 `gaps` 缺口待办：`gaps --enqueue` 为 12 个缺口领域生成 12 个幂等 Tide change（覆盖 23 个未过门），列出每门证据缺口与补证/豁免/复验任务；
8. ✅ 新增声明式验收门 `verification[].check`（6 种 kind）及校验/通用评估器；5 套范式发布 0.2.0 并全部改用声明式 `check`，0.1.0 原样保留供 diff/迁移，15 个领域 pin 已通过 `apply --all --write --upgrade` 升到 0.2.0；
9. ✅ 模块骨架纳入验门与构造器联动：`verify` 校验 `modules[]` 对应模块文件（缺/陈旧/被写保护拒绝均报 gap，模块可走 item 豁免），`collectDomainPatternModuleCoverage` 接入 `check-domain-patterns --strict`（module-gap 非 0 失败），`apply --scaffold` 把 pin 升级与受管模块重写合成一次命令；已用 `apply --all --write --scaffold` 为 15 个领域落盘 67 个模块文件（占位 README + 带标记 manifest），当前 module-gap=0；
10. 业务侧证据收口（2026-12-31，owner 全量授权）：逐域补齐并转正证据后，`verify --all` 70/70 门通过（0.3.0 发布后），0 门 gap，0 门豁免；新增真实可跑用例覆盖回测/基准/校准、交易履约状态机+幂等+对账+售后、检索空结果与通道故障区分。67 个模块已补齐 `implementation.json` 实现证据（`module-pending=0 module-implemented=67`）；`openspec/changes/domain-pattern-gates-<domain>/` 12 个待办 change 已勾选完成并归档到 `openspec/changes/archive/2026-12-31-domain-pattern-gates-<domain>/`。

11. ✅ 平台能力绑定层 0.3.0（2026-12-31）：5 套范式发布 `0.3.0`（保留 0.2.0/0.1.0），新增 `platform_bindings`（required / conditional / forbidden_reimplementations）、模块 `uses` 能力引用校验与 `platform-bindings` 验收门；15 个领域 pin 与 `domain-pattern-map.yaml` 经 `apply --all --write --upgrade --scaffold` 升到 0.3.0，67 个模块 `implementation.json` 补齐 `platform_bindings` 绑定证据（指向本仓真实平台实现文件 `lib/...`）；`verify --all` 当前 70/70 门通过、0 gap，`check-domain-patterns --strict` 与模块证据巡检均通过。

12. ✅ 平台能力注册中心与绑定真实性校验（2026-12-31）：新增 `docs/domain-patterns/platform-capabilities.yaml`（`platform-capabilities/v1`，13 项平台能力 / 21 个实现 / 52 个导出符号）与 `lib/platform-capabilities.js`，校验实现路径与导出符号真实存在；范式校验拒绝引用未登记能力；模块 `platform_bindings` 证据必须指向对应能力的权威实现路径，否则模块判 stale、`platform-bindings` 门报 gap；新增 `npm run check:platform-capabilities` 与 `lib/platform-capabilities.test.mjs`（3 条）及集成测试。

## 9. 已定决策（v1，原未决问题全部关闭）

- **单主范式 vs 叠加范式**：一个领域只挂一个主范式（蓝图一个 `pattern: id@version` pin，不引入多 pin 叠加）；叠加能力用范式内的可选 `modules[]` 表达；确需换范式走 `migrate`。
- **受管文件生成标记与写保护区**：`generated` 文件首行必须写 `// @generated-by: domain-pattern/<id>@<version> module=<moduleId>`；构造器/生成器只能创建新文件或重写同 pattern/module 的受管文件，手写文件（无标记）和归属其他模块的文件拒绝覆盖；`scaffold/editable` 已存在时不覆盖。写保护契约已由 `checkManagedWrite` 实现并测试，`scaffold` 已用它创建/重写 `generated` 模块的 `manifest.mjs`；未来业务生成器直接复用。
- **范式对象归属**：v1 以 `docs/domain-patterns/patterns/` 文件仓为唯一事实源，随 PR 评审并由 `check-domain-patterns` 门禁与 `domain-docs-patrol` 巡检；不迁入 `objects/` 注册表（避免与业务对象实例混层），后续如需运行时解析再从此处导出注册视图。
- **item 级豁免**：已落地在对照表领域条目的 `exemptions` 数组（`item` 可为 verification gate id 或 module id），带 `reason/owner/expiresAt`，过期/重复/字段缺失由校验门报错；`verify` 将对应门标 `exempt`、保留 `originalStatus` 并视为通过；领域级 `exempt` 保留用于无独立蓝图的领域。当前 17 领域未使用任何 item 级豁免；2026-12-31 补齐证据并发布 0.3.0 后 70/70 门通过，0 个真实缺口。

## 10. 试点与铺开状态（2026-12-31）

**代码与门禁**
- `lib/domain-pattern.js`：范式对象加载/校验（`domain-pattern/v1`）、对照表与蓝图 pin 门禁、构造器 `planDomainPattern` / `verifyDomainPattern` / `verifyAllDomainPatterns` / `applyDomainPattern`（支持 `scaffold` 联动）/ `applyAllDomainPatterns`、`collectDomainPatternModuleCoverage`、`pinBlueprintPatternText` / `upgradeBlueprintPatternText` / `migrateBlueprintPatternText` / `updateMapPatternPinText`、`diffPatternVersions` / `diffDomainPatternPin`；声明式验收门 `PATTERN_CHECK_KINDS` 与通用 `evaluateDeclarativeCheck`；验门缺口 `collectDomainPatternGateGaps` / `enqueueDomainPatternGateChanges`；模块骨架 `planModuleScaffold` / `applyModuleScaffold` / `applyAllModuleScaffolds`；模块证据巡检 `auditDomainPatternModuleEvidence`；受管生成文件 `buildGeneratedHeader` / `parseGeneratedMarker` / `checkManagedWrite` / `renderManagedFile`；
- `scripts/domain-pattern.mjs`：`list / validate / plan / verify (--domain <id> | --all) / apply (--domain <id> | --all) [--write] [--upgrade] [--migrate] [--scaffold]（dry-run 按目标 pin 预览模块/契约改写）/ diff (--domain <id> | <id>@<from> <id>@<to>) [--json] [--repo <dir>]`；`verify --all` 输出 17 领域组合视图（ok/gap/exempt/unpinned、各领域通过门数与未过门列表，含 item 豁免计数 `gatesExempt`），`--json` 输出 `domain-pattern-portfolio/v1`；`apply --all` 对全部非豁免领域批量执行构造器（缺 pin 补登、落后 pin 升级、按对照表迁移），豁免领域跳过；`apply --migrate` 在对照表已换范式但蓝图仍为旧 pin 时按对照表迁移蓝图 pin（可跨范式 id，version+1/updated/history，不改对照表）；`diff` 输出两个范式版本之间各节 added/removed/changed/unchanged 明细，`diff --domain <id>` 直接对比领域当前 pin 与最新版本；
- `scripts/check-domain-patterns.mjs`（`npm run check:domain-patterns`，支持 `--repo <dir>` 与 `--json`）：校验 5 套范式 / 15 个版本（含 changelog/唯一 module 与 gate id/各节非空/声明式 check/platform_bindings 与 uses 能力引用）、平台能力注册表（能力是否登记、实现路径与导出符号是否存在）、17 领域对照表、蓝图 pin 与版本落后（`BLUEPRINT_PATTERN_OUTDATED` 与 `BLUEPRINT_PATTERN_DEPRECATED` warning，`behind` 计数；`--strict` 下未 pin、落后或模块文件未齐（`collectDomainPatternModuleCoverage`）均失败）；
- `scripts/check-domain-pattern-modules.mjs`（`npm run check:domain-patterns:modules`，支持 `--run` / `--repo <dir>` / `--json` / `--timeout <ms>`）：遍历所有模块 `implementation.json`，校验 `path:` 证据存在、`external:`/`story:` 形状合法、`platform_bindings` 证据指向能力注册表登记实现；`--run` 去重复跑模块 `checks` 命令并报告回退，输出 `domain-pattern-module-evidence-audit/v1`；
- `scripts/check-platform-capabilities.mjs`（`npm run check:platform-capabilities`，支持 `--repo <dir>` 与 `--json`）：平台能力注册表独立校验入口；
- `lib/domain-pattern.js` 的 `auditDomainPatternModuleEvidence` 提供同一巡检内核，测试覆盖失效路径、空证据、`story/external` 放行与 `checks` 失败判定；
- item 级豁免、受管生成文件写保护、`scaffold` 与 `gaps --enqueue` 已由测试覆盖（过期/重复/未知 item 校验、`exempt` 计入 `ok`、标记解析与覆盖边界、dry-run/写入/幂等/重写/拒绝覆盖、全量跳过豁免领域、缺口收集与幂等入队、声明式验门规则评估与非法声明校验）；
- `lib/domain-pattern.test.mjs`（40 条测试）+ `lib/platform-capabilities.test.mjs`（3 条）+ `scripts/domain-docs-patrol.test.mjs`（6 条）+ `lib/transaction-lifecycle.test.mjs`（7 条）/ `lib/ontology-declaration-diff.test.mjs`（3 条）/ `lib/marketing-calibration.test.mjs`（2 条），合计 61 条。

**领域 pin（15/17）**
- `retrieval-catalog@0.3.0`：`serious-text`、`gov-politics`、`education`
- `analysis-workbench@0.3.0`：`law-workbench`、`data-ontology`、`bench`、`investment-research`、`marketing`
- `transaction-fulfillment@0.3.0`：`securities-trading`、`commitment-market`、`erp`、`ecommerce`
- `execution-tooling@0.3.0`：`video-creation`
- `surface-entry@0.3.0`：`serious-social`、`wanxing`
- 未 pin：无；`facet`、`yizuo-platform` 在对照表中声明带期限豁免（`exempt: {reason, owner, expiresAt: 2027-03-31}`，无独立领域蓝图、产品蓝图在产品级维护），过期由校验门报错 `MAP_EXEMPTION_EXPIRED`。

**模块文件落盘（2026-12-31）**
- 15 个已 pin 领域经 `apply --all --write --scaffold` 落盘 67 个模块文件：`domains/<domain>/pattern-modules/<patternId>/<moduleId>/README.md`（`scaffold`/`editable` 占位，已存在不覆盖）与 `manifest.mjs`（`generated` 受管文件，首行 `@generated-by` 标记，按版本自动重写）；
- `verify` 把模块文件与 `contract.mjs` 的缺失/陈旧/被拒绝视为 gap（`moduleFiles` / `moduleFiles.contract`），但模块条目同样支持 item 级豁免；`check-domain-patterns --strict` 当前 `module-gap=0 module-missing=0 module-stale=0 module-blocked=0 module-pending=0 module-implemented=67 contract-gap=0 contract-missing=0 contract-stale=0`——结构门通过，67 个模块均通过同目录 `implementation.json` 登记真实实现证据（实现/测试、产品入口与实例或 ready 故事）；
- 15 个领域各有一份 `contract.mjs`（共 15 份受管契约），把该领域所挂范式的 `frontend` 页面/原则、`abilities` 域与契约字段、`data_integration`、验收门清单、巡检项与迁移说明落到领域目录；范式发新版并 `apply --upgrade --scaffold --write` 时随版本号一起重写，不依赖人工逐域抄写。

**评估器覆盖**：5 套范式的 0.3.0 验收门均声明 `check`，由通用声明式评估器执行（基于蓝图故事状态/验收文本、domains.json 条目与模块 `implementation.json` 绑定证据；`keyword-ready` 支持 match/requireAcceptance/orKeywords；`platform-bindings` 核对 required 能力是否全部由已实现模块绑定）；0.1.0 历史版本走内置评估器；未知门 id 仍返回 `pending`。solution 实例解析按 `objects/instances/*/instance.json` 中 `kind=capability-solution` 且 `domain=<domain>` 匹配，优先 `<domain>-solution`（例：`serious-text` 解析到 `objects/instances/legal-solution-abilities/instance.json`）。

**当前 verify --all 汇总（2026-12-31，15 领域 pin 0.3.0，验门缺口已清零）**
- 17 领域：`ok=15`、`gap=0`、`exempt=2`（`facet`、`yizuo-platform`）、`unpinned=0`；门禁 70 pass / 0 gap / 0 pending / 0 exempt（原 55 门 + 15 个 `platform-bindings` 门）；
- 15 个已 pin 领域的结构模块全部 ok，67 个模块均 `implemented` 并带 `platform_bindings` 绑定证据；
- 5 套范式各自的验收门（含 `platform-bindings`）全部 pass，0 个真实缺口。

**版本落后巡检与升级**
- `check-domain-patterns --strict` 对 未 pin / 版本落后（`behind`）均失败；`domain-docs-patrol` 的 `patternLag` 段有落后领域时 `ok=false`、`--strict` 失败；
- `domain-docs-patrol --enqueue` 调用 `enqueuePatternLagChanges` 生成幂等升级 change `openspec/changes/domain-pattern-<domain>/`（proposal + tasks：先 `diff`，再 `apply --write --upgrade`，再 `verify` 与 `check-domain-patterns --strict`），不自动改蓝图；
- 构造器侧 `plan` 对「蓝图与对照表同 pin、但落后最新版本」产出 `upgrade-pattern-pin` 动作；`apply --write --upgrade` 同步改两处：蓝图 `pattern:` 换新版本、`version` +1、`updated` 与 `history` 补登，对照表该领域 `pattern:` 行同步替换；不带 `--upgrade` 时只计划不写入，跨范式（id 不同）或蓝图/对照表 drift 时拒绝升级；
- 批量推广用 `apply --all [--write] [--upgrade] [--migrate]`：一次扫全部 17 领域（豁免领域自动跳过，不生成幻影 pin 动作），返回每个领域的 written/planned；升级整个范式版本时无需逐领域手工执行；
- 换范式迁移：对照表把某领域改到另一个范式 id 后，`plan` 产出 `migrate-blueprint-pin`；`apply --write --migrate` 按对照表替换蓝图 `pattern:`（允许跨 id，version+1、updated、history），不改对照表；不带 `--migrate` 时只计划，避免误改 drift。

**构造器边界**
- `apply --write` 对缺失 pin 的蓝图做确定性补登（`version` +1、`updated`、`history`、插入 `pattern:`）；不带 `--upgrade` / `--migrate` 时已有 pin 不会被改写（幂等：再次 apply 无动作）；不自动生成 solution 实例或业务流程代码；
- 历史未过门项曾通过 `gaps --enqueue` 生成 `openspec/changes/domain-pattern-gates-<domain>/`（12 个领域 / 23 门）；2026-12-31 按 owner 授权补齐真实实现/回执后 `gaps` 输出 0 个领域 / 0 个门，12 个 change 已勾选并归档。

## 11. 跨项目推广（存量项目 → 领域范式，2026-12-31）

- 新增 `lib/domain-pattern-rollout.js` + `scripts/domain-pattern-rollout.mjs`（`audit` / `apply` / `rollout`）与项目组合清单 `docs/domain-patterns/project-portfolio.yaml`（15 个已 pin 领域对应 16 个既有项目仓库），设计见 `docs/domain-pattern-rollout.md`。
- 项目侧约定根目录 `domain-pattern.yaml`（`domain-pattern-adoption/v1`，`domain` + `pattern: <id>@<version>`）；构造器把受管契约 `contract.mjs`、`generated` 模块 `manifest.mjs`、`editable/scaffold` 模块 `README.md`（缺失才创建）落到项目 `domains/<domain>/pattern-modules/<patternId>/`，无标记手写文件拒绝覆盖，`implementation.json` 绝不自动伪造。
- 审计输出 `domain-pattern-project-audit/v1`：`adoption`（unadopted/outdated/adopted）、模块文件状态、`implementation.state`、契约状态、缺平台绑定能力、验证门（`platform-bindings` 可判 pass/gap，其余项目级门明确 pending），全部缺口进 `gaps[]` 且零缺口才 `ok=true`。
- 批量 `rollout` 输出 `domain-pattern-project-rollout/v1` 与 Markdown 报告（`--out docs/domain-patterns/rollout-report.md`），支持 `--write` 引导接入与 `--upgrade` 批量升级已有项目 pin；当前全量 dry-run：16/16 可访问，全部 `unadopted`，72 个模块文件缺失/待实现，120 项平台绑定缺失，60 个验证门待项目级证据。
- 测试：`lib/domain-pattern-rollout.test.mjs`（5 条，dry-run 不落盘、幂等、拒绝覆盖、`--upgrade` 门控、批量 rollout 与不可达项目）。

## 12. 领域编排解决模式 0.4.0 落地（2026-12-31）

- 6 套 active 范式 × 21 个版本；`domain-pattern-map.yaml@0.2.0` 17 个领域全部 pin `<business-pattern>@0.4.0`，`facet` 与 `yizuo-platform` 移除豁免并新建蓝图（`product-blueprints/facet.yaml`、`product-blueprints/yizuo-platform.yaml`）；
- 新增 7 项编排平台能力（`domain-pattern-engine`、`orchestration-mode`、`sprint-packetization`、`acp-dispatch-policy`、`verification-bindings`、`work-narrative`、`goal-gap-scan`），全部指向 `lib/` 真实实现；20 项能力 / 28 实现 / 73 导出符号；
- 175 个模块全部 `implemented`、`pending=0`；`check-domain-patterns.mjs --strict` 与模块证据巡检通过；
- `domain-pattern.mjs verify --all`：17/17 `ok`，144/144 门 pass，0 gap；`domain-orchestration.mjs verify --all --strict`：17/17 `ok`，102/102 检查 pass；`tide-verification.mjs validate`：249 条绑定（含 70 个分片）0 错误；
- `modes/orchestration-solution/mode.json` 通过 `facet mode validate`（10/10）与 `scripts/check-mode-docs.mjs`（12/12）。

## 13. Ability 组装范式 0.5.0（active）与范式转换过渡工具（2027-01-01）

- **范式**：5 套业务范式新增 `0.5.0`（active），统一新增 `ability-kits` 模块（uses `ability-composition`）、平台能力 `ability-composition` 与同名验收门（走 `platform-bindings` 检查）；6 套范式 / 26 个版本；`platform-capabilities.yaml` v1.2.0 = 21 能力 / 29 实现 / 79 导出符号。参见 ADR-0038 与 `docs/domain-patterns/ability-composition-requirement.md`。
- **能力实现**：`lib/ability-composition.js` 提供 `validateAbilityComposition`（contract 必需，toolkit/components/dashboards 可选）、`parseAbilityRef` / `satisfiesAbilityRange` / `resolveAbilityReferences`（pack 仅 `abilityId@range` 语义引用，兼容/不匹配/缺失分别判定）与 `validatePackAbilityReferences`。
- **过渡工具**：`lib/domain-pattern-transition.js` + `scripts/domain-pattern-transition.mjs`（`plan` / `apply` / `validate-abilities`，`npm run domain-pattern:transition`）：按域计算 from→to 差异（新增模块/能力/门）、输出 `owns.files` 互不重叠的工作包（18 槽分批）、把 `domain-pattern-map.yaml` 列为 integrator 串行独占；单域 `apply --write` 负责 pin 升级 + scaffold + 模块平台能力证据，dry-run 默认不落盘。设计见 `docs/domain-pattern-transition.md`。
- **引擎调整**：`latestVersionsOf` 支持 activeOnly，draft 不触发 behind 误报；pin 到 draft 给 `BLUEPRINT_PATTERN_DRAFT` 提示；`diffDomainPatternPin` 对 ahead/同版返回空 diff；`domain-orchestration` pin 检查兼容 `*@>=0.4.0`。
- **全领域迁移**：`education` 试点后，其余 16 领域按过渡工作包完成 pin 升级、`ability-kits` 脚手架与能力证据、受管 contract/manifest 重写；17/17 领域 `verify` pass，5 套业务范式 `0.5.0` 已提升为 `active`。历史工作包清单见 `docs/domain-patterns/transitions/ability-composition-0.5.0-plan.md` / `.json`（`domain-pattern-transition-batch/v1`，已完成）。
- **能力清单兼容**：`loadAbilityManifests` 同时识别 canonical `ability.json` 与旧版 `abilities/**/*.json`（`schema: ability/1` 且含 `contract`，`description` 归一为 `summary`）；`validate-abilities` 校验 17 个能力与 2 个 pack 的 `abilityRefs`，0 errors。
- **当前校验（2027-01-01）**：`check-domain-patterns --strict`：6 套 / 26 版本 / 21 能力 / 29 实现 / 17 领域 pinned / behind=0 / module-gap=0 / module-implemented=192；`check-domain-pattern-modules --run`：192/192 implemented、20/20 checks；`validate-abilities`：17 abilities / 2 packs / 0 errors；`domain-orchestration verify --all --strict`：17/17 ok、102/102；`tide-verification validate`：364 bindings、0 errors；`node --test lib/domain-pattern.test.mjs lib/ability-composition.test.mjs lib/platform-capabilities.test.mjs scripts/domain-docs-patrol.test.mjs lib/domain-orchestration.test.mjs`：57/57 pass。
