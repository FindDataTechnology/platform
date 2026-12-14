# workbench-command-palette Specification

## Purpose
TBD - created by archiving change add-workbench-command-palette. Update Purpose after archive.

## Requirements

### Requirement: 全局键盘唤起命令面板

工作台 SHALL 提供一个全局命令面板，由 `⌘K`（macOS）或 `Ctrl-K` 唤起/关闭；唤起后命令输入框 SHALL 获得焦点。当焦点已在文本输入框内时 `⌘K` MUST NOT 抢占（让浏览器/输入框自身处理）。

#### Scenario: 唤起与关闭

- **WHEN** 用户在任意工作台页面按下 `⌘K`/`Ctrl-K`
- **THEN** 命令面板浮层出现且输入框获得焦点
- **AND** 再按一次（或按 `Esc`）关闭它并把焦点还给原元素

### Requirement: 结果 SHALL 来自既有导航/设置注册表并按权限过滤

面板的跳转项 SHALL 从导航注册表（`NAV_SURFACES` + `NAV_FAMILIES`）与设置分区（`SETTINGS_SURFACES`）派生，并按族分组呈现。MUST NOT 另行硬编码一份去处清单。面板 MUST NOT 呈现当前用户按其布局/权限不可见的面——与侧栏读同一份收窄后的布局。

#### Scenario: 跳转到任意面

- **WHEN** 用户输入"团队"并回车
- **THEN** 导航到「智能体团队」面
- **AND** 面板关闭

#### Scenario: 不可见的面不出现

- **WHEN** 某面在当前用户布局中被收窄掉（如管理员专属设置）
- **THEN** 该面不出现在命令面板结果里

### Requirement: 面板 SHALL 提供"新建"等动作入口

面板 SHALL 提供一组动作项，至少：新建对话、新建文档、建团队/空间、打开副驾、打开设置。动作项 SHALL 复用各面既有的新建流程或既有全局触发，MUST NOT 新增后端枚举接口。

#### Scenario: 从面板新建

- **WHEN** 用户选中"新建空间"并回车
- **THEN** 落到智语并进入其新建流程（与在智语页点「开空间」等价）

### Requirement: 键盘可访问

面板结果 SHALL 具备 combobox + listbox 语义：结果列表 `role="listbox"`，高亮项经 `aria-activedescendant` 关联；`↑`/`↓` 移动高亮、`Enter` 执行、`Esc` 关闭。无匹配时 SHALL 呈现解释性空态，不空转。

#### Scenario: 纯键盘操作

- **WHEN** 用户只用键盘：输入、↓ 选中第二项、回车
- **THEN** 执行第二项且无需鼠标

#### Scenario: 无匹配

- **WHEN** 输入在去处/动作/对象里都没有匹配
- **THEN** 呈现"没有匹配"的解释性空态

### Requirement: 呈现 SHALL 遵守一盏蓝灯纪律

面板 MUST NOT 新增第二个强调色；选中/高亮 SHALL 取自既有 Workbench Blue 的 tint，状态沿用既有语义色；图标取自既有图标库，MUST NOT 以自造字符充当图标。

#### Scenario: 不引入第二强调色

- **WHEN** 面板同时呈现多组结果与选中项
- **THEN** 只有既有蓝色用于高亮/HUD，页面蓝色用量不增加

### Requirement: 对象项为可选增强且缺数据时整组缺席

面板 MAY 在数据可得时并入"对象"项（最近会话、我建的房间、可进入的团队等）；当对应数据缺失或未登录时，该组 SHALL 整体缺席，MUST NOT 渲染空组或伪造占位。对象项 MUST NOT 依赖为搜索而新增的重接口。

#### Scenario: 无会话数据时不显示最近组

- **WHEN** 聊天 store 尚无可列会话
- **THEN** 面板不出现「最近会话」组，其余跳转/动作照常

### Requirement: 对象项 SHALL 经既有轻列表懒加载并渐进并入

当数据可得时，面板 SHALL 把「对象」并入结果，至少覆盖四类：最近会话（chat store）、房间（`/api/zhiyu/rooms`）、文档（`/api/documents`）、舰队（`/api/fleets`）。对象数据 SHALL 走既有轻列表接口，MUST NOT 为搜索新增重接口或全文索引。对象组 SHALL 懒加载且不阻塞首屏：动作/去处/导航项先呈现，对象组在列表返回后并入，且 MUST NOT 抢走当前输入焦点或清空已输入文本。结果 SHALL 有界（每组 Top N）并带短缓存（约 30s），同一会话内多次开关面板 MUST NOT 每次重复请求。对象项 SHALL 带类型 micro-label，与同名导航面区分。

#### Scenario: 房间可被搜到并进入

- **WHEN** 用户输入某房间标题的片段
- **THEN** 结果出现该房间对象项（带「房间」类型标注）
- **AND** 回车落到 `/zhiyu/<roomId>`

#### Scenario: 渐进并入不打断输入

- **WHEN** 面板刚打开，对象列表尚未返回，用户已在输入
- **THEN** 动作/去处立即可用；对象组返回后并入结果，输入框焦点与已输入文本保持不变

#### Scenario: 缓存避免逐键请求

- **WHEN** 同一会话内用户多次开关面板
- **THEN** 对象列表在缓存有效期内不重复请求后端

#### Scenario: 不可见对象不出现

- **WHEN** 当前用户对某类对象无可见权限或未登录
- **THEN** 该类对象整体缺席，其余结果照常

### Requirement: 对象项 SHALL 按最近访问置顶

面板 SHALL 在本机记住用户最近打开的对象（房间/文档/舰队，少量并有时间上限），并在下一次打开时把仍可见的最近项置于一个「最近」组靠前呈现，空查询即可「接着上次」。不可见/已删除的对象 MUST NOT 作为死链出现。

#### Scenario: 接着上次

- **WHEN** 用户上一次次打开过某房间，随后再次唤起 ⌘K 且查询为空
- **THEN** 该房间出现在「最近」组靠前
- **AND** 回车可直接进入该房间

#### Scenario: 失效最近项不出现

- **WHEN** 某最近对象已被删除或当前用户不可见
- **THEN** 它不出现在最近组里

### Requirement: 文档对象项 SHALL 定位到具体文档

选中文档对象项 SHALL 打开知识面并聚焦该具体文档（如经 `?doc=<id>`），MUST NOT 只落到知识列表顶部。聚焦时 MUST NOT 破坏知识面既有的 query 参数。

#### Scenario: 搜文档即定位

- **WHEN** 用户搜某文档名并在命令面板回车
- **THEN** 落到 `/knowledge` 且该具体文档被滚动到并短暂高亮

### Requirement: 对象项 SHALL 提供对象级次动作

对象项除主「打开」外 SHALL 提供至少一个次动作（如在当前标签打开为主、`⌘↵`/`Ctrl-↵` 在新标签打开同一对象），且次动作复用既有路由、MUST NOT 新增后端接口；次动作 MUST NOT 以每行内联按钮堆破坏单行列表。

#### Scenario: 新标签打开

- **WHEN** 用户在对象项上按 `⌘↵`
- **THEN** 该对象在新标签打开，面板关闭
