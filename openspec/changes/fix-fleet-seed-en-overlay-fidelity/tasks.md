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

## 4. 后续（本单不做）

- [ ] 4.1 service-desk / invest-morning / intel-brief / content-factory / product-intro / architect
      按 1.4 的方法逐个补（每个都要逐句对读，不靠比例）
