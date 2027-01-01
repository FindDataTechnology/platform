# 交给潮汐：UI 能力层的归位

**一句话**：不另起一个 tide。把 ds 当**能力底座**，按「契约演进归提案岗、执行归实施岗、判据归审核/验证岗、顺序归主理人、分簇归调度岗」五处接入；默认不开新岗位。

---

## 一、为什么这一步必须是 pack

我读过 `fleet-packs/tide/tide-coding-roles/`（manifest / cast / template 三件）和 `tide-implementer` 的 persona。潮汐的岗位不是"人设"，是四个挂载位：

| 挂载位 | 在岗位包里的字段 | 对 ds 意味着什么 |
| --- | --- | --- |
| 工具面 | `mcpServers[].registryName` + `allowTools` | `dsm` 六个工具可以被收窄给某个岗 |
| 技能 | `skills[].content`（正文内联） | 迁移纪律能随包分发，不靠人记 |
| 判据 | acceptance command（"gate 只执行 command、读退出码"） | `dsm verify` / `ds lint` 直接就是判据 |
| 节奏 | `cadence` / 编排边 | 迁移可按波次推进，不用人盯 |

所以"做成 packs"不是形式要求：**一次性脚本没法被 cast、没法被审、没法被版本化，也没法成为一个岗位能引用的东西**。反过来，只有当能力表现为「一条可执行命令 + 一份可读技能 + 一本台账」，它才可能被潮汐的 gate 判、被审核岗驳、被主理人按版本顺序合并。

还有一层：`tide-implementer` 的 persona 里已经写着"做 UI / 前端任务必读 `tide-components-contract`"。**接口早就留好了**，我做的不是新接口，是给这个接口一份能落地的内容。

---

## 二、盘上现在的实况（我读过代码，不是推测）

| 层 | 在哪 | 是什么 | 规模 |
| --- | --- | --- | --- |
| 范式层 | `packages/facet-components` v1.0.0 | 页面级组合件，schema + guide 驱动，零运行时依赖，`--fc-*` 两层变量 | 9 件（data-table / master-detail / form-dialog / filter-bar / dashboard-grid / kpi-row / ui-states / data-hooks / tanstack-query-adapter），251 个变量 |
| 原子层 | ds（本轮产物） | 17 个组件契约 + 皮肤 + 适配器 + 十道闸门 + 迁移包 | 契约 0.8.0，适配器 331 行，闸门 10 道 |
| 治理 | 两边各有一套 | fc：`theming.test.ts` 抽 `v()` 调用，未声明即红；ds：契约→生成→闸门 | — |

**两个必须说清的问题，它们决定接入方式：**

### 问题 1：职责重叠（比"组件少"更贵）

fc 的 `data-table` / `ui-states` / `form-dialog` 已经各自实现了一套表格、空/错/载四态、表单弹窗的 DOM；ds 的 `Table` / `Empty` / `Modal` 也实现了一遍。**同一个页面同时用两层，就是两个表格实现、两套键盘行为。** 这跟"组件少"是两件事：现在不是缺件，是同一件有两个。

处置建议（分两步，不是一次重构）：

1. **短期（本轮之后即可做）**：边界写死——ds 管"人与 agent 交互的最小单元"（输入、按钮、表格、弹层、状态位），fc 管"页面骨架"（列表页、主从、看板、KPI 行）。一个页面里 fc 的 `DataTable` 就用 fc 的，不要旁边再摆一个 ds 的 `Table`。
2. **中期**：fc 的 `data-table` 收敛为「ds `Table` 的配置化包装」——fc 的真价值是 schema 与 guide（agent 可读的配置面），不是那段 DOM。这一步要单独一个 change，收益是消掉一份实现，代价是 fc 一次 breaking。

### 问题 2：主题有两个源（这个已经有工具解决了）

fc 的 Layer 1 是 `--fc-*`（56 个），ds 的是 `--ds-*`（自带明暗两档）。两层同屏就会"同一个主色两种蓝"。

我加了一道桥：`scripts/gen-fc-bridge.mjs` —— **把 fc 的 Layer 1 变量指向 ds 的 token，fc 的 Layer 2 由它自己派生**（fc 保证"未声明的变量必须红"，所以只要 Layer 1 对齐，251 个变量全部跟过来）。

实测：**56 个 Layer 1 里 37 个已指向 ds token，19 个登记为"不由 ds 供给"并写明理由**（如 `--fc-color-info`：ds 还没有 info 语义色；`--fc-skeleton-*`：ds 没有 Skeleton）。这道桥已接进 `ds verify`，产物 `generated/fc-bridge.css` 与 `.json` 是确定性生成物，改契约不同步就红。

那 19 个缺口就是下一批 token 的清单——**不是拍脑袋列的，是桥接对账对出来的。**

---

## 三、归位：六岗各拿什么（默认不开新岗）

| 岗位 | 拿什么 | 判据 / 纪律 |
| --- | --- | --- |
| **调度岗** | 迁移按**文件簇**开波次——dsm 的台账本来就是 per-file，天然对齐"文件不相交才可批处理" | 不做；只在 triage 时把"同一缺口撞了 ≥3 个簇"记成提案建议 |
| **提案岗** | 契约的 owner。缺口证据来自 `dsm plan --json` 的阻塞项（带行号与理由），不是拍脑袋；契约变更走 `ds contract diff` → `snapshot` | change 里必须写：撞到哪个阻塞、契约加了什么、`diff` 判 major/minor、快照版本号 |
| **实施岗** | 挂两个技能：改写后的 `tide-components-contract`（两层映射 + 迁移入口）+ 新增 `tide-ui-migration`。在 lane worktree 里跑 `dsm scan/plan/migrate/verify` | 只在簇内改；`dsm` 阻塞就整文件不动、报回；**永不合并 main** 不变 |
| **审核岗** | 把 `ds lint` 的错误码（DS001–DS014）当 must-fix 项；审"有没有手搓 table/card"；契约变更审 `diff` 的 semver 判得对不对 | 判据不判对象的卡 MUST block（沿用现有纪律） |
| **验证岗** | 证据 = 真渲染截图 + `conformance` 16 条（两套实现同一批断言），不是本地单测 | "CI 绿 + acceptance 打到真判点"不变，多一条：UI change 必须带渲染证据 |
| **主理人** | 合并顺序：**契约版本变更先合，用方后合** | 理由是可执行的：`pack.json` 里写着 `requires.contract >= 0.8.0`，契约没先进 main，`dsm` 会拒跑（版本闸） |
| **运维岗** | 无关 | — |

### 为什么不把这件事全压给实施岗

实施岗的三个结构限制决定了它接不住：

1. **它只在一个簇里干活**（persona 里写死"每回合只被分配一个分簇"）——看不到跨簇的同一缺口，而契约恰恰是跨簇的公共面。
2. **它永不合并 main**——没有能力让契约变更落地，只能提分支。
3. **它按卡交付**——契约演进不是一张卡能装下的，它是"下一个波次的前提"。

把它压给实施岗的结果是可预测的：每个簇各自在自己的文件里绕一下，最后长出第二个 antd。

### 也不建议现在开"设计系统岗"

理由跟上面同源：提案岗已经在做"缺口 → 目标契约 → 立 change"，再开一个岗就是同一件事两个 owner，直接违反 `E1` 的职责互斥判据（那 13 条负向对照臂里就有"职责重叠"这一类）。

**开第七岗的触发条件写清楚**（届时再开，不是因为"重要"就开）：
- 单个波次里"契约变更"类 change ≥ 2 张，且
- 同一缺口在 ≥ 3 个簇里重复出现，且
- 提案岗已经开始为了契约变更而挤掉"产品缺口"的立账

三条同时成立，才把契约 owner 独立成岗。

---

## 四、可直接粘贴的接入片段

### 4.1 给实施岗的判据（acceptance command 本体，不是 note）

```bash
# 1) 这个簇里不许再出现直连 antd（允许 adapters/ 内部）
bash -c '! git grep -nE "^import[^;]*from .antd.;" -- src'

# 2) 迁移台账在这一簇内必须是绿的
bash -c 'node <ds>/packs/ds-migrate/bin/dsm.mjs verify --root . | tee /tmp/dsm.out; grep -q "tsc ：0 个 error" /tmp/dsm.out'

# 3) 类型闸门（契约 props 不允许被绕过）
bash -c 'npx tsc --noEmit -p tsconfig.json'

# 4) 契约仓自身（只有改契约的卡才需要）
bash -c 'npx ds verify --full'
```

这四条都满足"断言写进 command 本体"：能红、能复跑、不依赖 note 里的文字。

### 4.2 技能改动（两处，都在 `fleet-packs/tide/tide-coding-roles/`）

1. **改写 `tide-components-contract`**：现在的正文只讲 `packages/facet-components` 九件范式件，缺原子层。改写方向——开头加一张两层表（原子层 ds / 范式层 fc），把"造 UI 前先查索引"扩成"两层都查"；把"不手搓 table/card"的理由从"丢主题"升级成"会被 `ds lint` 判红"。
2. **新增 `tide-ui-migration`**：正文直接取 `ds/packs/ds-migrate/SKILL.md`（六命令、三条硬规矩、阻塞三分类、契约演进流程），再加一段潮汐特有的：簇内跑、阻塞报回、台账路径 `.dsm/ledger.json` 随卡交付。

### 4.3 工具面

**先不注册 MCP。** 理由：`E1''` 要求 `mcpServers` 引用命中条线能力目录，dsm 现在不在 catalog 里；硬塞会让发布闸红。实施岗有 shell，CLI 面完全够用。等 catalog 收了这个条目再开 `allowTools`（`dsm_scan` / `dsm_plan` / `dsm_migrate` / `dsm_verify` / `dsm_status` / `dsm_report` 六个，按岗位收窄给实施岗与审核岗）。

---

## 五、我现在**没有**做的事（要你点头才动）

1. 没有改 `fleet-packs/tide/tide-coding-roles/` 的任何文件——那是市场分发的生产包，改它要走 `validate_manifest.py` 与发布闸。
2. 没有往条线能力目录加 `dsm`。
3. 没有动 `packages/facet-components`（消重叠那步是独立 change，得先定冻结策略）。

---

## 六、这件事怎么算成

| 阶段 | 判据（都能跑） |
| --- | --- |
| 接入 | 实施岗在 `legacy` 类仓库跑一次波次，`dsm status` 汇总无 `blocked`，且该波次的 acceptance 四条全绿 |
| 有效 | 连续 3 个波次里，"手搓 table/card" 类审核意见降到 0；契约变更 change 的 `diff` 判定无一次被审核岗驳回 |
| 有价值 | 一个真实存量页面从 antd 迁到契约，`dsm` 自动编辑占比 ≥ 60%，剩余阻塞全部落在"人决策"三分类里，没有一条是"工具不知道怎么改" |

---

## 七、传感面接进实施岗（本次新增，改动小、约束硬）

前面几节讲的是「按契约写」。这一节补的是「用数据证明写对了」——两者缺一，实施岗就只是在**产代码**，
不是在**改系统**。

### 要加进 `tide-coding-roles` 的三处（文案已可直接贴）

**① `tide-components-contract` 末尾加一节**

```markdown
## 交付证据：UI 改动必须带改动前后的传感数据

任何碰界面的卡片，证据里必须有这一行，缺它视为「只到展示层」，不算完成：

    观测：<组件>.<事件>[<限定词>] <before> → <after>

取数方法：`packs/ds-observe`（`dso ingest` / `dso report` / `dso compare`）。
没有 before 的改动不算优化，只能算「改了」。
```

**② `tide-ui-migration` 的步骤表加一步（放在「跑闸门」之前）**

```markdown
| 4.5 | 取改前基线 | `node scripts/telemetry-spec.mjs && dso ingest telemetry/*.jsonl --run <card>-before` |
```

并把「跑闸门」那一步的产出改成「闸门 + `dso compare <card>-before <card>-after`」。

**③ 实施岗 persona 的可判硬约束再加一条**

```markdown
⑦ 碰了界面的卡片，证据里必须有 `观测：… before → after`；没有前值的，审核岗直接退回，不讨论。
```

### 为什么这条约束值钱

`tide` 现有的判据全部是「代码层面可判」（lint、tsc、acceptance 命令）。界面类卡片一直缺一个
**同级别的判据** —— 于是「按钮改得更好点了」只能靠人吵。有了传感数据，它就变成一行数字：

```
观测：Button.press[blocked] 3 → 0
```

这行的真假可以复核（`dso query --component Button --event press --run <label>`），
所以它和 acceptance 命令一样是**可判的**，不是自我描述。

### 发版注意（踩过的坑）

- 包体大时必须从 facet pod 内 `POST http://127.0.0.1:3200/api/packs`，公网会被 WAF 拦成 403；
- body 要 `Buffer.concat(chunks)` 直传，分块转字符串会把汉字劈成 U+FFFD；
- 改完必须核对 16/16 技能逐字节一致，别只看返回码。
