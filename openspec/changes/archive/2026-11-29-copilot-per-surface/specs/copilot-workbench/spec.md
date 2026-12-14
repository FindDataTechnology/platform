# Spec Delta

## MODIFIED Requirements

### Requirement: 工具面只含读工具与提议通道

副驾可见的工具面 SHALL 只含该面声明允许的**读工具**与平台提供的 `propose_action`；
MUST NOT 含任何写类工具（含看板视图变更类动作）。副驾发起写操作 SHALL 一律经提议通道，
由人确认后由闸执行。

唯一例外是舰队面（`fleets`）：该面 MAY 暴露 `fleet_apply` 一项写工具，且 MUST NOT 暴露其他任何写类工具。`guidance_submit` 属提议通道——它只落一条 pending patch，须 owner 批准后才生效——MUST NOT 因它写入一条待批记录就被算作写工具。`fleet_apply` 的批准纪律由 `agent-fleet-architect` 承载——副驾 SHALL 先在对话中完整呈现草稿 diff 与成本预估、等待用户明确批准后才调用；apply 前的服务端重校验 MUST NOT 被省略。这个例外只属于舰队面，MUST NOT 被推广为「结构化的写工具都可以」。

任一面的 card `tools.readTools` 若为空，副驾仍可对话与提议，但 SHALL NOT 声称自己读过任何
宿主数据。

#### Scenario: 无读工具时不假装读过

- **WHEN** 某面 card 未声明任何读工具，用户问「这块板上现在是什么」
- **THEN** 副驾如实说明自己读不到板面数据，并给出可行的下一步（例如让用户描述，或去可用该数据的面）

#### Scenario: 视图变更也只能提议

- **WHEN** 用户要求副驾「把这张图挪到最前面」
- **THEN** 副驾发出一个视图变更提议，界面上出现待确认卡片
- **AND** 在用户确认前，看板不发生任何变化

#### Scenario: 舰队面的写工具只有 apply 一项

- **WHEN** 检查舰队面副驾暴露的工具列表
- **THEN** 写类工具只有 `fleet_apply`
- **AND** 其他任何写工具（含看板视图变更）都不在该列表内

#### Scenario: 未获批准不执行

- **WHEN** 用户只说「帮我建一个三人团队」而尚未确认草稿 diff
- **THEN** 副驾只产出草稿与预估，不调用 `fleet_apply`
- **AND** 库中不出现新舰队

## ADDED Requirements

### Requirement: 智能体团队与智语首页各有专属副驾面

副驾面集合 SHALL 包含 `fleets` 与 `zhiyu` 两个面，各自一张 card，三轴独立解析。`fleets` 面挂载在智能体团队页（列表与详情路由），`zhiyu` 面挂载在智语首页（房间列表）；智语房间页已有原生对话，MUST NOT 再挂副驾。

两个面的 card SHALL 声明宿主上下文键，并随每回合送达模型；上下文与用户正文分开标注，用户可清除。

#### Scenario: 舰队页打开的是舰队副驾

- **WHEN** 用户在 `/fleets` 打开副驾
- **THEN** 生效的是 `fleets` card，上下文含当前舰队标识（未选中时如实为空）
- **AND** 不是线看板的 `dock` card

#### Scenario: 智语房间内不再多一个入口

- **WHEN** 用户进入 `/zhiyu/:roomId`
- **THEN** 页面上只有房间自身的对话入口
- **AND** 不出现智语副驾的第二个入口

### Requirement: 面专属读工具必须真的读得到该面数据

面 card 声明的读工具 SHALL 覆盖该面的宿主对象；MUST NOT 以其他面的读工具冒充。舰队面 SHALL 声明 `fleet_list`、`fleet_spec_read`、`fleet_turns_read`；智语面 SHALL 声明房间名册、单房间详情与通知读取。

部署没有 per-user cell 身份时（共享实例），智语面 SHALL 由宿主页把房间摘要作为上下文随每回合递交，使「我有哪些空间」仍可回答；此时读工具 SHALL 如实说明「该部署不可用」，MUST NOT 把网关的 401 原文当作答案抛给用户。

#### Scenario: 舰队副驾读得到舰队

- **WHEN** 用户问「我这个团队现在有几个岗、谁在失败」
- **THEN** 副驾经 `fleet_list` 与 `fleet_turns_read` 读到真实数据
- **AND** 回答中的岗数与失败数与 cockpit 读数一致

#### Scenario: 智语副驾读得到房间

- **WHEN** 用户问「我有哪些房间、回复上限是多少」
- **THEN** 副驾经智语读工具读到真实名册与上限
- **AND** 不引用看板数据

#### Scenario: 共享部署用宿主上下文作答

- **WHEN** 部署没有 per-user cell 身份、读工具返回不可用，用户仍问「我有哪些房间」
- **THEN** 副驾用宿主页递交的房间摘要作答
- **AND** 不把「Authentication required」当作空间信息

### Requirement: 智语管理只产出提案，确认走既有 REST

智语面的写意图（建房、邀请、改名/上限/预算、结束房间）SHALL 只以结构化提案卡表达；提案工具 MUST NOT 直接写库或调用写接口。用户确认后 SHALL 由浏览器以当前会话身份调用既有 REST 执行，与手工表单同一条路径、同一鉴权与校验。

提案卡 SHALL 逐项列出将被改变的值，并允许取消；取消后房间状态逐字段不变。

#### Scenario: 提议建房不落库

- **WHEN** 用户说「建一个只有我、回复上限 3 的房间」
- **THEN** 副驾产出提案卡，列出标题与上限
- **AND** 在用户确认前，`GET /api/zhiyu/rooms` 不出现新房间

#### Scenario: 确认后走同一写路径

- **WHEN** 用户点击提案卡的确认
- **THEN** 浏览器调用与手工表单相同的 REST，房间按提案值创建
- **AND** 提案卡标记为已完成，不重复提交

#### Scenario: 取消零变更

- **WHEN** 用户取消提案卡
- **THEN** 不发出任何写请求
- **AND** 房间与成员逐字段与提案前一致

### Requirement: 复杂面的空态以副驾起草为主行动

智能体团队与智语首页在「还没有内容」的空态 SHALL 把「让 AI 起草一个」作为主行动，点击打开该面副驾并带上页面上下文；手工创建 SHALL 保留为次行动。空态 MUST NOT 只有一句说明而没有下一步。

#### Scenario: 空团队页给出 AI 入口

- **WHEN** 用户在没有团队的部署打开 `/fleets`
- **THEN** 空态主按钮打开舰队副驾
- **AND** 次按钮打开手工创建

#### Scenario: 空智语页给出 AI 入口

- **WHEN** 用户没有房间时打开 `/zhiyu`
- **THEN** 空态主按钮打开智语副驾
- **AND** 副驾收到「这是智语首页、当前没有房间」的上下文
