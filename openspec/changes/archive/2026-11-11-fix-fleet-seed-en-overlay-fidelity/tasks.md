# Tasks — fix-fleet-seed-en-overlay-fidelity

## 1. 摸清"待补"的判据与候选

- [x] 1.1 结构层是否还有缺口
  - 实证：7 个 seed 的 en 结构覆盖已 1:1（agents 数、成员 title、KPI label 全部对齐）；
    `guide`/`notes`/`skills` 除 architect notes 外均未声明 ⇒ **结构层无缺口**
- [x] 1.2 闸的盲区
  - 实证：闸只查字段存在与 guide"恰好 3 步"；所有 seed 的 guide 步数均为 0 ⇒ 该路径未被覆盖
- [x] 1.3 信息等价的机器初筛（en/zh 字符比 + 语义锚点）
  - 实证：company 1.00 / service-desk 1.14 / invest-morning 1.11 / intel-brief 1.17 /
    content-factory 1.31 / product-intro 2.08 / architect 2.49 / invest-trading 3.71
- [x] 1.4 逐句确证（不只看比例）
  - 实证：company-fleet 的 en 丢了三处——「agents 上限 3 ⇒ 助理为 existing-persona 引用岗」、
    「编导段 supervisor 式 dispatch（显式边，非全舰 implicit）」、「铸造/packId + 真源/测试钉住」；
    并把 萬星成员误写成 "runner-seat reference post"（zh 是 a2a optional 成员、缺位降级）

## 2. 改第一个候选（company-fleet）

- [x] 2.1 重写 `i18n.en.description`：zh 四句逐句对应，补回三处缺口，术语沿用文件已有口径
- [x] 2.2 不改结构字段（agents / fleet / KPI 一个不动）

## 3. 验

- [x] 3.1 锚点扫描：company-fleet 缺项 **0**（en/zh 1.00 → 2.83）
- [x] 3.2 locale gate **5/5 绿**（结构不回归）
- [x] 3.3 逐句对读通过（zh 4 句 ↔ en 4 句）：
  ① 名册构成+两处降级 → 保留并补 `a2a optional member (degrading…)`、纠正 "runner-seat" 误写；
  ② agents 上限 3 ⇒ 助理为 existing-persona 引用岗 → **补**；
  ③ 编导段 supervisor dispatch（显式边、非全舰 implicit）→ **补**；
  ④ 铸造/packId + 真源/测试钉住 → **补**
- [x] 3.4 反向验证：删掉刚补的编导段 → 锚点扫描重新报 `真源+测试钉住 / dispatch/派活`；
      还原后缺项 0

## 4. 其余候选逐个跟进（同一判据）

- [x] 4.1 `company-fleet` → 缺项 3 → **0**（en/zh 1.00 → 2.83），已随本单首个提交上产
- [x] 4.2 `service-desk-fleet` → 缺项 3 → **0**（en/zh 1.14 → 3.46）
  - zh 第 1 句还漏了一处承诺「**不整体失败**」（现 en 补 `instead of failing as a whole`）；
  - 第 2 句「恰 3 岗满编无引用岗」整句缺失 → 补 `Exactly 3 posts, fully staffed, with no reference post.`；
  - 第 3 句编导段整句缺失 → 补 `event edge bot:{{SERVICE_BOT}}` 入站唤醒、bot 为运营期通道实例
    （缺位由运行期如实判定）、一线 `reports upward`、组长可 `dispatch` 直接派单；
  - 第 4 句铸造/真源样板缺失 → 补 packId/agents/placeholders + source of truth + pinned by test；
  - **锚点集在本轮扩了两条**（`{{SERVICE_BOT}}` 占位符、`不整体失败`），因为 company-fleet 那轮
    的六条锚点覆盖不到这两类——判据要随证据扩张，而不是只用一开始想到的那几条；
  - 反向验证：删掉编导段 → `{{SERVICE_BOT}} / dispatch / 入站唤醒 / report 上行` 四个锚点同时报缺
- [x] 4.3 `invest-morning-fleet` → 缺项 4 → **0**（en/zh 1.11 → 3.59）
  - zh 四句，原 en **只覆盖第 1 句**：
    ① 三层级联 + 首席汇总拍板 + 风控被动岗（受委托/拍板批复唤醒）→ 原有，保留；
    ② 「演示」那句整句缺失 → 补：三层组织、`{{fleetContext}}` **只注入直接下级**、中间层向上浓缩、
       交易日节奏、escalate 驱动的被动岗；
    ③ 编导段整句缺失 → 补：`trigger+handoff` 级联（两研究员晨检完成接棒首席）+ 首席 `dispatch`
       委托风控官；
    ④ 铸造/真源样板缺失 → 补 packId/agents + source of truth + pinned by test
  - **锚点集再扩到十条**（新增 `trigger+handoff 级联`、`只注入直接下级`、`交易日节奏`、`被动岗/受委托`）
    —— 这三类是本 seed 特有的语义，前两轮的通用锚点扫不到
  - 反向验证：同时抹掉 `{{fleetContext}}` 半句与编导段 → `{{fleetContext}} / 只注入直接下级 /
    交易日节奏 / trigger+handoff / dispatch` **五个锚点同时报缺**，还原后 5/5 绿
- [x] 4.4 `intel-brief-fleet` → 缺项 4 → **0**（en/zh 1.17 → 3.31）
  - zh 四句，原 en 覆盖第 1 句但**漏一个短语**「派生报数」：
    ① 巡检/主编 8 点合成/集群引用岗 → 原有；补 `derived reporting`（fan-out 引用**与**派生报数，
       原 en 只写了 fan-out）；
    ② 「演示」那句整句缺失 → 补：双情报源并行、晨报流、cluster 引用岗（**公司种子只演示了 a2a**）；
    ③ 编导段整句缺失 → 补：`trigger+handoff` 链（两情报员巡检完成接棒主编合成）+ 集群 `report` 上行；
    ④ 铸造/真源样板缺失 → 补 packId/agents + source of truth + pinned by test
  - **锚点集扩到十条**（新增 `派生报数`、`fan-out 引用`、`双情报源并行`、`晨报流`、`集群 report 上行`、
    `只演示`）——本 seed 的语义特征与前三个都不同，通用锚点用不上
  - 反向验证：抹掉编导段与 `derived reporting` → `派生报数 / trigger+handoff / 集群上行` 三个锚点报缺，
    还原后 5/5 绿
- [x] 4.5 `content-factory-fleet` → 缺项 3 → **0**（en/zh 1.31 → 3.33）
  - zh 四句，原 en **只覆盖第 1 句**：
    ① 周流水线 + 被动岗（受委托唤醒、唯一横向协作通道 delegation）→ 原有，保留；
    ② 「演示」那句整句缺失 → 补：**周节奏流水线**、被动岗受委托唤醒、**文档工具面**；
    ③ 编导段整句缺失 → 补：`trigger(周一)→handoff` 流水线（主编→策划→撰稿）+ 撰稿 `dispatch`
       委托审校 + 审校 `report` 上行主编；
    ④ 铸造/真源样板缺失 → 补 packId/agents + source of truth + pinned by test
  - **锚点集扩到九条**（新增 `trigger(周一)→handoff 流水线`、`文档工具面`、`周节奏`、
    `唯一横向协作通道`、`被动岗受委托唤醒`、`审校 report 上行`）
  - 反向验证：抹掉编导段与 `document tool face` → `文档工具面 / trigger→handoff / 审校 report 上行`
    三个锚点报缺，还原后 5/5 绿
- [x] 4.6 `product-intro-fleet` → **先纠一处自己的误判**，再补真实缺口（en/zh 2.08 → 2.55）
  - **误判**：候选表里写它"缺降级/空态"是**我锚点正则的假阳性**——zh 是「无降级路径」，
    en 早已写 `has no degraded path`，而我的正则只认 `downgrade|empty-state|vacant`，
    **不认 `degraded`**。修正正则后该项本来就不缺。
  - **真实缺口（四处）**：
    ① `maxAgents 50` 后面丢了出处「**2026-10-30 用户裁决放宽，75df6914**」——决策可追溯性丢了；
    ② **整句缺失**：「预校验兼容性结论（2026-10-30 实证）：无 cadence / 显式 `cadence:null` 的岗位
       直接通过 `parseFleetTemplate` —— design D2 的值守 cron 回退方案无需启用」；
    ③ 五线**中文原名**（寻数·壹座/识律/柏讯/谦面/萬星）：zh 明写"以官网中文页原文为准"，
       en 只有英译名 ⇒ 那条口径只落实了一半；
    ④ 同上句的 `cadence:null` 与 D2 回退结论随 ② 一起补。
  - 反向验证：抹掉 ①②③ → `用户裁决/75df6914 / 预校验兼容结论 / cadence:null / 五线中文原名`
    四个锚点同时报缺，还原后 5/5 绿
- [x] 4.7 `fleet-architect` → **再纠一次候选表的说法**：不是「缺真源样板一句」，是缺两处**限定语**
      （en/zh 2.49 → 3.42）
  - **先按用户要求验收判据本身**：拿已验证的正则跑 5 个已修 seed，全部命中 `source of truth`；
    确认这根尺子能读到正确文本后，才用它量 architect。
  - **实测：样板句其实在**——`packId/placeholders are filled by the minting script; tests pin this
    manifest.` 已经存在，「测试钉住」也不缺。真正缺的是两处：
    ① 「本文件是**清单真源**」这个定性（en 无 source of truth）；
    ② 钉的是**哪一道闸**：zh 是「必须通过 **pack 清单校验**」，en 只写 "tests pin this manifest"，
       没说是 pack manifest validator。
  - 修法：只扩后半句，改成 `… this file is the source of truth for the manifest, and the test pins
    that it must pass the pack manifest validator.`——原有措辞一字不动，diff 可逐句核对。
  - 反向验证：把后半句退回 "tests pin this manifest." → `清单真源 / 通过 pack 清单校验` 两处
    重新报缺，还原后 5/5 绿。
  - 备注：本 seed **无 `fleet` 段**，闸的 fleet 断言按设计跳过；`notes` 的 zh/en 都齐。

## 5. 收口

- [x] 5.1 六个候选 + 本单首个 seed 全部处理完（company / service-desk / invest-morning /
      intel-brief / content-factory / product-intro / architect）
- [x] 5.2 全量锚点对账 + 相关闸确认无回归后归档
  - **锚点对账**：8 个 seed（含 invest-trading 参照）**全部 0 缺项**；
    en/zh 依次 3.42 / 2.83 / 3.33 / 3.31 / 3.59 / 3.71 / 2.55 / 3.46
  - **相关闸 5 套全绿**：`test-official-locale-gate` + `test-fleet-templates` +
    `test-product-intro-seed`（合跑 34/34）、`test-fleet-template-locale` +
    `test-fleet-template-publish-gate`（合跑 12/12）
  - 归档时注意：`openspec archive` **不搬 `.openspec.yaml`**（上一轮实测），归档后须核对并补齐
