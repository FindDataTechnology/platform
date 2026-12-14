## MODIFIED Requirements

### Requirement: 副驾入口与独立会话

壹座 web SHALL 只在能解析出产品线上下文的面上提供副驾 dock 入口——线看板
（`/boards/:line`）、pack 市场面、团队/舰队面——入口 SHALL 是该面页面内的一枚明确控件，
SHALL NOT 是全局悬浮入口。无线上文的页面（主对话、知识库、设置等）MUST NOT 渲染
dock 入口：那里的对话入口是主对话本身与萬星跨线副驾。

打开的 dock SHALL 是覆盖在内容区的浮层，MUST NOT 遮挡导航侧栏；侧栏折叠时该限制随之解除。

副驾 SHALL 使用独立会话，MUST NOT 写入或干扰用户当前的主对话会话，MUST NOT 改变主对话
的滚动位置与草稿。副驾会话 SHALL 可按线持久化，并在再次打开时恢复。

副驾 dock SHALL 支持客户调整尺寸：拖拽边缘改变宽高，以及一键在「默认尺寸」与「放大尺寸」
之间切换。缩放 MUST NOT 重建会话——关闭前已进行的对话在尺寸变化后 MUST 仍然存在。尺寸
SHALL 在同一浏览器下次打开时沿用，且放大尺寸 MUST NOT 超出视口。

#### Scenario: 打开副驾不打断主对话

- **WHEN** 用户在主对话流式回答期间打开副驾
- **THEN** 主对话继续流式渲染，副驾在其独立会话中交互

#### Scenario: 关闭再打开恢复上下文

- **WHEN** 用户关闭副驾后再次打开同一看板的副驾
- **THEN** 副驾恢复该线此前的会话内容

#### Scenario: 无线上文的页面没有 dock 入口

- **WHEN** 用户打开一个没有线上下文的页面（配置、知识库、团队等）
- **THEN** 页面上不存在副驾 dock 入口，也不出现指向无上下文会话的浮层控件

#### Scenario: dock 打开时不遮挡导航

- **WHEN** 桌面宽度下用户从线看板打开副驾 dock
- **THEN** dock 的浮层出现在导航侧栏右侧，侧栏的菜单与会话列表保持可见可点

#### Scenario: 放大 dock 不丢会话

- **WHEN** 用户在副驾里已有多轮对话后点击「放大」
- **THEN** 面板放大到更大尺寸，全部对话内容仍在，可继续在同一会话里追问

#### Scenario: 缩放尺寸被记住

- **WHEN** 用户调整过 dock 尺寸后关闭，再在同一浏览器打开
- **THEN** dock 以该尺寸出现（放大态则沿用放大尺寸），且不超出视口

### Requirement: 壹座页面挂载萬星跨线副驾并递送本站特有上下文

壹座 web SHALL 以 `copilot.js` loader 单标签挂载萬星跨线副驾（`data-line="yizuo"`），
SHALL NOT 自行实现 postMessage 协议。

挂载 SHALL 按路由收窄：**本身已有原生对话入口**的页面 MUST NOT 呈现萬星副驾——整页对话
（`/chat*`）、房间对话（`/zhiyu*`）、线看板与舰队页与市场页（这三类面由页面内的
`CopilotDock` 承担带线上下文的对话）、以及登录中转页。其余页面（配置、知识库、记忆、
应用中心、团队、设备等）SHALL 维持挂载。

「不呈现」MUST 同时意味着不占据交互区域：被收起的跨线副驾 MUST NOT 拦截宿主页面点击。

同一页面在任一时刻 SHALL 至多呈现一个对话入口。

宿主 SHALL 提供 `context()` 钩子，返回本站特有的页面上下文，至少包含当前路径；
在看板页 SHALL 额外带 board line，在 pack 检查页 SHALL 额外带该 pack 的标识。
上下文形状 SHALL 为 `{ line?, page?, entity?, intent? }`，与萬星宿主协议一致。

壹座的宿主身份模型是 `forward_auth`（身份由代理头注入，浏览器侧无 ID token），
与萬星 `identify()` 契约要求的 ID token 不兼容。壹座 SHALL NOT 实现 `identify()`；
副驾的身份升级 SHALL 由萬星自身的登录流程承担——访客首次使用时经萬星 popup 登录一次，
此后该浏览器内免登录，额度为完整访客额度而非匿名日额。

这是明确的体验折中（壹座用户需单独登录一次萬星），SHALL NOT 被当作缺陷修复，
除非将来改为「宿主服务端身份断言」形态。

#### Scenario: 副驾在壹座页面上浮起

- **WHEN** 用户打开一个没有原生对话入口的壹座页面
- **THEN** 萬星副驾按绑定解析结果挂载，未绑定或已暂停时不注入（页面不留死卡）

#### Scenario: 主对话页不出现第二个对话入口

- **WHEN** 用户打开 `/chat` 或某个 `/zhiyu` 房间
- **THEN** 页面上不存在萬星副驾的圆钮，也不存在任何第二个对话输入框

#### Scenario: 看板页只有 dock 一个对话入口

- **WHEN** 用户打开 `/boards/facet`
- **THEN** 页面头部有副驾 dock 入口，且不存在萬星副驾的圆钮

#### Scenario: 首次使用经万星登录升级

- **WHEN** 已登录壹座的用户首次打开副驾并发起回合
- **THEN** 副驾提示登录萬星；用户完成万星 popup 登录后即以完整访客额度对话，
  此后同一浏览器内免再登录

#### Scenario: 看板页带 board line

- **WHEN** 用户在 `/boards/facet` 打开副驾并提问
- **THEN** 首轮消息带标记前缀，其中含该看板的 line 标识，agent 能据此理解用户在看的哪条线

#### Scenario: 未登录时按绑定层级工作

- **WHEN** 未登录访客在壹座打开副驾
- **THEN** 副驾按万星侧该线绑定的访客层级工作（该线当前配置为需登录），不报错也不留死卡

### Requirement: 跨线副驾与 CopilotDock 的职责边界

壹座的 `CopilotDock` SHALL 保留，职责收窄为**运行时操作**：切换该 cell 使用哪个 pack
作为助手（`preset`，会重启运行时）、以及 pack 的深度检查交互。

「这条产品线的对外副驾」这个角色 SHALL 归萬星跨线副驾承担，四条线统一身份、额度与协议。

`CopilotDock` 的 preset 注入与关闭后恢复行为 SHALL 保持不变。

两者 SHALL NOT 同屏并存：有 `CopilotDock` 入口的面上萬星副驾 MUST NOT 呈现；其余
页面只有萬星副驾。用户因此不需要在视觉或文案上分辨「哪个是对话、哪个是设置」——
所在面即判据。

#### Scenario: dock 的 preset 切换照旧可用

- **WHEN** 用户从看板打开 CopilotDock 并切换聚焦预设
- **THEN** 运行时切换生效，主对话 agent 选择器同步反映，关闭时按既有规则恢复

#### Scenario: 跨线副驾不承担 preset 切换

- **WHEN** 用户在萬星副驾里要求「换一个助手」
- **THEN** 副驾不执行 preset 切换（那是运行时操作，跨站协议不支持），只作说明或引导到 dock

#### Scenario: 两个入口不同屏

- **WHEN** 用户在有 `CopilotDock` 入口的面上
- **THEN** 該面上不存在萬星副驾入口；导航到配置类页面时反之，萬星副驾出现而 dock 入口不存在

#### Scenario: 两个入口并存不混淆

- **WHEN** 壹座页面同时存在萬星副驾浮窗与 CopilotDock 入口
- **THEN** 两者的入口在视觉或文案上可区分——一个用于对话、一个用于切换助手与检查 pack
