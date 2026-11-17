## RENAMED Requirements

- FROM: `### Requirement: 全局副驾入口与独立会话`
- TO: `### Requirement: 副驾入口与独立会话`

## MODIFIED Requirements

### Requirement: 副驾入口与独立会话

壹座 web SHALL 只在能解析出产品线上下文的面上提供副驾 dock 入口——线看板
（`/boards/:line`）、pack 市场面、团队/舰队面——入口 SHALL 是该面页面内的一枚明确控件，
SHALL NOT 是全局悬浮入口。无线上文的页面（主对话、知识库、设置等）MUST NOT 渲染
dock 入口：那里的对话入口是主对话本身与萬星跨线副驾。

打开的 dock SHALL 是覆盖在内容区的浮层，MUST NOT 遮挡导航侧栏；侧栏折叠时该限制随之解除。

副驾 SHALL 使用独立会话，MUST NOT 写入或干扰用户当前的主对话会话，MUST NOT 改变主对话
的滚动位置与草稿。副驾会话 SHALL 可按线持久化，并在再次打开时恢复。

#### Scenario: 打开副驾不打断主对话

- **WHEN** 用户在主对话流式回答期间从某线看板打开副驾
- **THEN** 主对话继续流式渲染，副驾在其独立会话中交互

#### Scenario: 关闭再打开恢复上下文

- **WHEN** 用户关闭副驾后再次打开同一看板的副驾
- **THEN** 副驾恢复该线此前的会话内容

#### Scenario: 无线上文的页面没有 dock 入口

- **WHEN** 用户停留在 `/chat`、`/knowledge` 或其他不解析出产品线的页面
- **THEN** 页面上不出现副驾 dock 入口，也不出现指向无上下文会话的浮层控件

#### Scenario: dock 打开时不遮挡导航

- **WHEN** 桌面宽度下用户从线看板打开副驾 dock
- **THEN** dock 的浮层出现在导航侧栏右侧，侧栏的菜单与会话列表保持可见可点

## ADDED Requirements

### Requirement: 萬星跨线副驾以收起态挂载

壹座挂载萬星跨线副驾时 SHALL 让其初始为收起态（仅呈现启动器），
MUST NOT 在页面加载后自动展开面板；展开 SHALL 由用户点击启动器触发。

首屏 SHALL NOT 同时出现两个可展开的助手浮层——萬星副驾保持收起，副驾 dock 只在有线
上下文的面上以页面内控件存在。

#### Scenario: 首屏只见到启动器

- **WHEN** 用户打开查看板的壹座页面
- **THEN** 右下角只有萬星副驾的启动器（收起态），没有自动展开的助手面板

#### Scenario: 用户点击后展开

- **WHEN** 用户点击萬星副驾的启动器
- **THEN** 副驾面板展开，此后按其协议工作（上下文、身份升级、问询卡不变）
