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
- [ ] 4.3 `invest-morning` / `intel-brief` / `content-factory` / `product-intro` / `architect`
      按同一方法逐个补（每个都要逐句对读，不靠比例）
