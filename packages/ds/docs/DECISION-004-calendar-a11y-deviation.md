# DECISION-004：接受 antd DatePicker 的日历语义偏差（并留好出口）

- 状态：已采纳（2026-12-23）
- 相关：`docs/DECISION-003`（实现外包 antd）、`conformance/deviations.json`

## 背景

一致性验收的观测项 A8 在两套实现上跑同一段检查（角色、`gridcell`、选中态、月份朗读文本）：

| 目标 | 结果 |
|---|---|
| 零依赖版（Zag 1.49.4） | 35 格，`role="gridcell"`、`aria-selected` 正确、焦点回补到 `[data-focus]` —— 语义完整 |
| antd 6.7.4 DatePicker | 面板是 `.ant-picker-dropdown` + `<table>`，**无 `role="grid"`、无 `role="gridcell"`、无 `aria-selected`、无月份朗读文本** |

也就是说：用键盘和鼠标的人一切正常（键盘轨迹、Esc、日期选择都对），**用读屏的人拿到的是一张裸表格，
听不到"哪天被选中""今天是哪天"**。axe（WCAG 2 A/AA）不会报这一条——它不是自动可测的违规，但违反 APG 的
日历网格模型。

## 选项

| 方案 | 代价 | 风险 |
|---|---|---|
| A. 直接给 antd DOM 打补丁（MutationObserver 补 `role`/`aria-selected`） | 20 行 | 与第三方内部 DOM 强耦合，antd 小版本换结构就静默失效；违反 DECISION-003 的"不碰实现层" |
| B. React 侧 DatePicker 改为自研 Zag 适配（其余 6 个仍用 antd） | 一个组件的双实现 | 两套 DatePicker 行为要长期同步；但 Zag 版已在零依赖路径上跑通并有 18 条断言 |
| C. 提 upstream，等修 | 0 行 | 时间不可控；期间读屏用户一直是坏的 |
| D. 如实登记偏差 + 文档声明 + 留 B 作为出口 | 0 行代码 | 需要诚实披露，不能假装达标 |

## 决定

**选 D，并把 B 作为条件触发的出口。**

理由：这一轮的目标是"把技术底子打牢"，不是"消灭所有偏差"。打补丁（A）会让实现层重新渗进我们的代码，
而它带来的收益是可以用 B 彻底解决的真实问题；先记录、先披露、先让判据红得明白，比偷偷改 DOM 更专业。

具体落地：

1. `conformance/deviations.json` 每次运行覆盖写，把缺口写成数据，不写成"我们回头再看"。
2. A8 是**观测项**，打印 `⚠` 并入库，不计入 PASS/FAIL —— 因为它是已知偏差，不是回归。
3. 涉及 `<DatePicker>` 的页面若面向读屏强要求（政务、医疗、金融合规审计），**直接走 B**：
   `adapters/react/date-picker-zag.tsx`（尚未创建，创建时复用 `behavior/src/behavior.js` 的 mounter）。
4. 提 upstream 的 issue 作为长期解，一旦 antd 修好，A8 会自动从 `⚠` 变 `✓`（检查是数据驱动的）。

## 退出条件（什么时候这条 ADR 失效）

- antd 给日历面板补上 `role=grid/gridcell` + `aria-selected` → 直接采纳，删掉本 ADR 的偏差条目。
- 或者我们决定全站 DatePicker 都走 Zag 版 → 本 ADR 被 DECISION-005 取代。
