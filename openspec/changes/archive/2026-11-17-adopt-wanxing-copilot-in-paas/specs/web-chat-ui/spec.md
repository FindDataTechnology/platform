## ADDED Requirements

### Requirement: 壹座页面挂载萬星跨线副驾并递送本站特有上下文

壹座 web SHALL 以 `copilot.js` loader 单标签挂载萬星跨线副驾（`data-line="yizuo"`），
SHALL NOT 自行实现 postMessage 协议。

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

- **WHEN** 用户打开壹座任一页面
- **THEN** 萬星副驾按绑定解析结果挂载，未绑定或已暂停时不注入（页面不留死卡）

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
两个入口并存时，页面 SHALL 让用户能分辨哪个是对话、哪个是设置。

#### Scenario: dock 的 preset 切换照旧可用

- **WHEN** 用户从看板打开 CopilotDock 并切换聚焦预设
- **THEN** 运行时切换生效，主对话 agent 选择器同步反映，关闭时按既有规则恢复

#### Scenario: 跨线副驾不承担 preset 切换

- **WHEN** 用户在萬星副驾里要求「换一个助手」
- **THEN** 副驾不执行 preset 切换（那是运行时操作，跨站协议不支持），只作说明或引导到 dock

#### Scenario: 两个入口并存不混淆

- **WHEN** 壹座页面同时存在萬星副驾浮窗与 CopilotDock 入口
- **THEN** 两者的入口在视觉或文案上可区分——一个用于对话、一个用于切换助手与检查 pack
