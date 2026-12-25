# tide-mechanism-tests — spec delta

## Purpose

us-tide-subscribe-not-poll：watch --follow 已实现（tide.mjs watch），事件游标 语义（不丢不重、断线续传）无回归测试——今晚多次作为值守主通道使用，全靠人工观察。 us-tide-archive-when-done：archive-sweep 已在 launcher 每 10 分钟跑，判定 「卡全终态 + strict 过 → 归档」无测试——归档错了会销毁 change 目录，风险面大。 us-tide-notes-evidence-hygiene：verify 笔记收敛机制存在（每卡同步落 notes/）， 「同卡同轮不重复」无测试。

## ADDED Requirements

### Requirement: 三条已实现机制必须有回归测试与故事证据

`watch --follow` 游标语义、archive-sweep 归档判定、verify 笔记卫生三条机制
SHALL 各有一个真实路径的回归测试（不 mock 台账）；测试 MUST 含负例断言
（构造坏输入时判据真红，证区分度）；`acceptance.yaml` SHALL 把三条故事的
A1 场景绑到对应测试。任一测试无法在坏输入上判红，其故事 MUST NOT 结转。

#### Scenario: 游标语义有区分度

- **WHEN** 构造事件序列与落在事件间隙的 --since 游标
- **THEN** 正常游标下事件不丢不重；坏游标断言真红
- **AND** acceptance.yaml 的 subscribe A1 绑定该测试

#### Scenario: 归档两条件各缺一项即拒（负例）

- **WHEN** 台账仍有非终态卡（或缺 strict 过），跑归档判定
- **THEN** 拒归档并给出可读 reason；备份先于移动
- **AND** 两条件都满足时归档成功

#### Scenario: 笔记重复被抓住（负例）

- **WHEN** 同卡同轮构造两份同内容 verify 笔记
- **THEN** 卫生判据判红并点名重复文件
