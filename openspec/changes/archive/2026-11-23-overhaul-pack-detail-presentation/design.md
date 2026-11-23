# Design

## Context

详情页的渲染层是两份代码：`web/src/components/packs/PackDetailPage.tsx`（宿主壳：章节导航、右栏订阅卡、facade/cluster/deploy/boundary 段）与 `AgentSpecSheet.tsx`（共享三桶 + 记忆/看板/团队/绑定段）。两个宿主消费同一份：壹座 `/agents/:packId`（`web/src/pages/AgentPackDetailPage.tsx`）与谦面 `#/packs/<id>`（`facet/web/src/App.tsx`）。这是本次改动能一处生效两处的原因，也是回归面。

三个既有约束决定了做法：

1. **派生只在一处**。`lib/pack-pillars.js::derivePillars()` 与 `lib/team-derivation.js::deriveTeam()` 是唯一派生点，服务端在 `gateway/packs.js:1834-1842` 把它们挂在详情响应上。渲染层不得再派生——本次全部是「消费已下发的结构」，不改这两个模块。
2. **文案必须五语**。`scripts/check-locales.js` 是硬门；`scripts/test-agent-spec-sheet.mjs` 逐个检查 `packs.specSheet.*` 在五语非空。
3. **字号有阶梯**。`facet/web/DESIGN.md` §1 规定 prose 不得低于 `text-xs`，`text-[11px]` **不是**合法档位（既低于下限又不在微标白名单），而 `AgentSpecSheet.tsx` 现有 8 处。`scripts/design-lint.mjs` 以 ratchet 计这个数。

实测数据（100 个在架包）决定优先级：`fleet` 40、`console` 11、`acceptance` 11、`monitoring` 11、`memory` 9、`board` 4、`connector_bindings` 3 —— **40 个条目有读者该看的结构**；而 `promise`/`outcomes`/`examples`/`identity` 均为 0。所以本次的收益集中在「把已声明的东西显示出来」，而不是「让作者多写」。

## Goals / Non-Goals

**Goals:**

- 让详情页的每一段回答一个读者问题，而不是转储一个声明。
- 把 `derivePillars()` / `deriveTeam()` 已产出、已被响应携带、但未渲染的 12 项事实接上。
- 导航与内容**双向**一致，并有测试钉住两个方向。
- 一页一组徽章、一个锚点一个元素。
- 同一概念五语各自只有一个词。

**Non-Goals:**

- 不推广作者侧 v2 显示字段（`promise`/`outcomes`/`examples`/`audience`/`identity`）。它们的采纳率是 0/100，属于内容供给问题，不是展示问题；本次只保证一旦作者写上就能显示好。
- 不本地化 persona 正文（`lib/pack-locale-coverage.js` 的 D11 决定：persona 是运行指令，在 locale 面之外）。
- 不改服务端派生、不加新端点、不改响应形状。
- 不做视觉世界的替换（不是 redesign），保留既有 token 与三栏骨架（`facet/web/DESIGN.md` §8）。

## Decisions

### D1 — persona 折叠，不做派生摘要

**决定**：岗位正文默认折叠为「岗位名 + 汇报关系 + 节奏 + KPI 标签」，读者点击展开全文。折叠态**不生成任何新句子**。

**为什么不派生摘要（方案 B）**：从技能名 + KPI 槽位 + 编排边自动生成「这个岗每周干什么」读起来最好，但它**新造了一个真源**——同一份 manifest 会有两个描述，其中一个人写的、一个机器拼的，而 `pillars`/`team` 的存在理由正是「不要出现第二个答案」。而且它无法诚实地覆盖 60% 没有任何可摘要字段的包，那些包会得到一个空泛的生成句，比不生成更糟。

**为什么这不是新增设计**：`openspec/specs/agent-spec-sheet/spec.md` 已经写着「the persona SHALL support a summary with expandable full text」——本次是让实现追上已有契约。

**代价**：想看作者原话的读者要多点一次。以现在的量级（persona 占 900×2389 页面约 850px，且第一屏止于第一个岗位卡）这个交换是划算的。

### D2 — 记忆段改为四轴卡，`inherited_from` 决定可见态

**决定**：以 `pillars.memory.rows` 为数据源，按四个轴分组（`store` / `read` / `write` / `process`），每轴一张卡。每行三态：

| 态 | 判定 | 渲染 |
|---|---|---|
| 作者声明 | `declared !== null` 且 `effective === declared` | 生效值，标注来源级别 |
| 平台默认 | `declared === null` | 生效值 + 「平台默认」 |
| 声明被改写 | `declared !== null` 且 `effective !== declared` | 两个值并列 + 谁改的 |
| 未执行 | `executed === false` 且 `declared !== null` | 上面任一态 + 「未执行」标记 |

**为什么用 `inherited_from` 而不是比较字符串**：只有它能区分「作者写了 1200」与「作者没写、平台给 1200」。这两件事在页面上必须不同，否则读者会把默认值当成这个包的设计意图。

**不显示「0 条记忆」**：与既有 `memoryUndeclared` 的既有纪律一致——未声明与零条是两个事实。

`guidance`（每岗记忆章程）单独成段，按 `agentId` 归属到岗位，因为它回答的是「谁记、记什么」，与四轴不是同一问题。

### D3 — 看板段复用 `console.block.*` 文案，不再新增一套块名

**决定**：`pillars.dashboard.blocks[].block` 已是闭集 id（`team`/`stream`/`kpi`/`decisions`/`spend`/`orchestration`，由 `lib/console-blocks-spec.js` 定义），中英文名已在 `web/src/locales/*/common.json` 的 `console.block.*`（岗位 / 指标 / 最新汇报 / 待拍板 / 花费 / 结构）。详情页**直接消费这组已存在的键**。

**为什么**：团队控制台页面（`ConsoleBody.tsx`）用同一组键渲染同一批块。详情页另起一套名字，会让同一个块在两个页面叫两个名字——这正是 `facet/web/DESIGN.md` §9「一名一概念」要阻止的事。

`headline` 是 `"kpi.hit_rate"` 形式的路径。渲染为「头条：<块名> · <字段含义>」；字段含义无字典，因此**只渲染块名部分**并把原始路径降为 `title` 属性（可 hover 查看），不猜字段的人话。

### D4 — 外部系统改为五列表格

**决定**：`manifest.connector_bindings[]` 的 `external_system` / `surface` / `direction` / `credential` / `optional` 渲染为列，`note` 单独占整行（它是作者的完整说明，不适合塞进格子）。

**为什么不用卡片列表**：现在的形态是把四段用 ` · ` 连成一句，读者无法跨系统比较「哪个要写权限」。三列以上同构数据，表格是对的形状；`note` 是自由文本，留在表下。

**响应式**：窄屏（<640px）退化为「每行一张卡，字段名在上值在下」——`facet/web/DESIGN.md` §8 要求窄屏不出现横向滚动，五列表格在 390px 宽必然滚动。

### D5 — 新增验收段与监控段，命名上把 `board` 与 `console` 分开

**决定**：
- 验收段消费 `team.acceptance[]`（`deriveAcceptance` 只投影 `kind` / `target` / `expect`，**不含 rubric 正文**——rubric 在 release 面之后，这是既有决定，本次不越界）。
- 监控段消费 `manifest.monitoring`（`anomaly_criteria[]` / `escalate` / `notify`）。
- 产物卡 `manifest.board` 单独一段，命名为「产出」；`console` 那段命名为「看板」。两者在 `lib/board-spec.js` 与 `lib/console-blocks-spec.js` 里是**互斥校验**的两个概念，展示层必须分开。

**为什么必须分开**：`board-spec.js` 开头就写了混用是真实失败模式——「这支队产出什么」与「我怎么看它」会被同一批字段描述，改一处坏两处。展示层如果都叫「看板」，这个分界在读者眼里就不存在了。

### D6 — 章节导航由派生结果决定，不由原始字段决定

**决定**：`sectionsFor()` 改为读 `pack.pillars` / `pack.team` 的 `state`，而不是 `pack.manifest.memory` / `.console` / `.cluster` 是否存在。

**为什么**：实测有 2 个在架包（仅有角色级 `memory`）——`derivePillars()` 报 `present`（内容渲染了），`sectionsFor()` 看包级 `memory` 为 null（导航没有该项、内容也没有锚点）。导航的判据必须与渲染的判据同源，否则这个分歧必然重现。

**测试**：现有 `e2e/facet-shell.spec.js:504` 只断言「每个导航项有锚点」（A→B）。新增反向断言（B→A），并加一个仅角色级 `memory` 的夹具。

### D7 — 徽章去重：规格书保留，宿主页头让出

**决定**：`PackDetailPage` 页头不再渲染类型徽章与官方徽章，只保留 `visibility=private`、`adopted`、`vendor`、`pricing` 这些**规格书不表达的**信息。结构徽章与来源徽章由 `AgentSpecSheet` 统一渲染。

**为什么这样分而不是反过来**：规格书是共享契约（`agent-spec-sheet` spec 第一条要求「同一 agent 在每个面渲染一致」），徽章属于规格书；而私有可见性、定价、厂商署名是市场动作，规格书不承担。

**锚点收敛**：规格书的 `testIdPrefix` 在详情页是 `pack`，与宿主页头的 `pack-official-badge` 撞名。去重后每页该锚点恰好一个元素。

### D8 — `SpecPillars` 类型补全

**决定**：`web/src/lib/packs-api.ts` 的 `SpecPillars` 补 `axes`、`declaredAt`，并把 `dashboard.blocks` 从 `{id?, kind?}` 改为 `{block, params?, surfaces}`。

**为什么**：类型比服务端旧正是这一层丢字段的机制之一——`dashboard.blocks` 类型里没有 `block` 字段，所以想渲染块名的实现者会以为它不存在。该类型文件已声明它「mirror of derivePillars()」，就必须真的 mirror。

### D9 — 目录页物种集合取部署实际可列者

**决定**：`SPECIES_SPECS` 保持五个（facet 没有 `/api/plugin-catalog`，该端点只在 `server/routes/plugin-supply.js`，属壹座），把文案从「六个物种」改为按 `SPECIES_SPECS.length` 插值；「全部」页签的物种卡改为承载该物种的一句话说明 + 计数，删掉「Open this species」这句无信息量的文案。

**为什么用插值而不是写死五**：将来 facet 接上插件端点时，文案自动跟上，不会第三次出现「N 与页签数不符」。

## Risks / Trade-offs

- **[两个宿主同时改，回归面翻倍]** → 共享组件是刻意的；e2e 覆盖两个宿主（`e2e/facet-shell.spec.js` 是谦面，`e2e/packs.spec.js` 是壹座），新增段落两边各加一条。
- **[折叠 persona 让「它就是怎么干活的」变得不可略读]** → 折叠态保留岗位名 + 节奏 + KPI 标签，这三项已能回答「它按什么节奏产出什么」；展开成本是一次点击。
- **[把 `null` 改成「平台默认」后，读者可能以为平台默认值是这个包的特性]** → 每行显式标注来源级别（`resource`：来自本包 / 平台默认 / 来自角色），不靠颜色区分。
- **[表格在窄屏退化可能与 DESIGN.md §8 的「不得横向滚动」冲突]** → D4 已定：<640px 转卡片式。
- **[接线 11 条既有文案后可能发现某条语义现在不合适]** → 它们在五语都存在但从未上线，措辞未经真实页面检验；接线时逐条核对，不合适就在本次改写（改动只影响未上线的文案，无兼容负担）。
- **[`design-lint` 的 `text-[11px]` 债务]** → 本次触及的行顺手降到 `text-xs`，其余不动，避免一次性大改导致 ratchet 基线抖动。

## Migration Plan

单次 PR，无数据迁移、无端点变更、无兼容层。回滚 = revert 该 PR（渲染层改动，服务端未动，旧客户端不受影响，新旧包数据都仍可正确渲染——因为所有新段都是「声明了才出现」）。

顺序：类型补全（D8）→ 记忆/看板/工具/绑定四段（D2/D3/D4）→ 新增验收/监控/产出三段（D5）→ 导航与徽章修正（D6/D7）→ 目录页（D9）→ 五语文案补齐 → e2e 双向断言。

## Open Questions

- **岗位 persona 的派生摘要（上一轮的方案 B）是否值得做**：本设计明确不做（D1）。若之后仍觉得折叠态信息不足，可以在**服务端**派生一次岗位摘要并作为新的派生点纳入 `deriveTeam()`，而不是在渲染层拼——但那是另一份 change，且需要先定义「摘要不得编造」的判据。
- **`monitoring` 与 `acceptance` 在团队控制台页是否也应呈现**：本设计只在详情页（订阅前）呈现。控制台是运行面，它已经有自己的读数块；两者是否要互相链接留待观察真实使用。
