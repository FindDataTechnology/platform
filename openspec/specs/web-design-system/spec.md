# web-design-system Specification

## Purpose
壹座 web 工作台（浏览器与桌面同一代码）的设计地基能力：定义全站消费的色彩三层纪律（灯/状态/序列）token、可继承的 UI 原语套件、以及看护两者的 design-lint 棘轮门。批②③及未来任何页面 change 的表现层行为以本能力为契约。

## Requirements

### Requirement: 色彩三层纪律 token 供给

主题层 SHALL 向全站暴露三层色彩语义名：灯（`primary`，唯一含义=正在干活/焦点/用户发言/每视图唯一主操作）、状态（`--status-running` / `--status-paused` / `--status-failed` / `--status-waiting` / `--status-unknown` 五个钉扎别名，前四者分别钉扎既有 success/muted-foreground/destructive/warning 色值，`unknown` 从既有中性 token 派生且须配合可辨形态/label）、序列（`--series-1..4`，从灯色同 hue 派生的等差色阶，唯一合法多系列计量色源）。新增或改值的色 SHALL 只经主题层单点声明；页面与组件 MUST 消费语义名，不得直接消费色值字面量。

#### Scenario: 状态钉扎唯一

- WHEN 任一页面渲染 running/paused/failed/waiting/unknown 之一的状态指示
- THEN 其颜色取自对应状态语义名之一，且与 DESIGN.md 词表逐一对应

#### Scenario: 序列色阶只在多系列处启用

- WHEN 一张计量图表面同时显示两个及以上系列的条/线
- THEN 各系列颜色取自 `--series-1..4`；单系列计量 MUST 用灯色

### Requirement: 颜色永不单独表意

任何以颜色传达状态的界面元素 SHALL 同时提供文字或图标承载同一信息；仅靠色相区分状态的位置 MUST 存在非色彩冗余，否则视为违规。

#### Scenario: 胶囊双承载

- WHEN 状态胶囊以色区分 running 与 waiting
- THEN 胶囊同时携带可读文案（i18n 来源），屏读器与色觉障碍用户可获取同一区分

### Requirement: 原语套件供给与零硬编码文案

地基 SHALL 在共享组件目录提供并导出下列原语：Card、StatusPill、Tabs、Select、Tooltip、Toast v2、ConfirmDialog、PageShell、StatesKit（Skeleton / EmptyState / ErrorState）。全部原语 MUST 经 props 接受一切用户可见文案，MUST NOT 内嵌任何语言字面量；原语的暗亮两态 SHALL 随既有主题联动，桌面与浏览器渲染同一实现。

#### Scenario: 无串供给

- WHEN 任一原语在无文案 props 的构建产物中被检索
- THEN 不存在任何语言的硬编码用户可见串（i18n 门与源码扫描均不得因原语报新串）

### Requirement: Tabs 键盘与角色契约

Tabs 原语 SHALL 以 `role=tablist`/`role=tab`/`aria-selected` 呈现，方向键在 tab 间移动焦点、Home/End 跳首尾，激活态 SHALL 以 `aria-selected=true` 标注。

产品内**每一处页签条** SHALL 由该原语渲染，MUST NOT 再有手搓的 `role="tablist"` + 类名活动态实现：分散实现丢掉的不是外观一致性，而是键盘可达性（方向键不换页、Home/End 不跳首尾、无 roving tabindex），对只有键盘的用户等同于禁用。活动态的判据 SHALL 是 `aria-selected`，MUST NOT 由某个颜色类（如 `border-primary`）承担——类名是外观细节，语义属性才是契约。

既有 testid 契约（如 `*-tab-<slug>`）SHALL 通过原语的 `itemProps` 注入保留，MUST NOT 因为收编而改名或消失。

#### Scenario: 方向键换页

- WHEN 焦点位于任一 tab 且按下 ArrowRight
- THEN 焦点移至相邻 tab 且其内容可见，`aria-selected` 随焦点更新

#### Scenario: Home 与 End 跳首尾

- WHEN 焦点位于中间某个 tab 且按下 Home（或 End）
- THEN 焦点落到首个（或末个）可用 tab，内容随之切换

#### Scenario: 每一处页签条都走原语

- WHEN 在 `web/src` 里检索 `role="tablist"`
- THEN 除 `components/ui/tabs.tsx` 自身外没有第二处手写实现

#### Scenario: 活动态由语义属性承担

- WHEN 任一页签条的选中项被检查
- THEN 它带 `aria-selected="true"`，且其样式不依赖 `border-b-2`（2px 彩色边）表达选中

#### Scenario: 收编不改公开锚点

- WHEN 某页面签条从手搓迁到原语
- THEN 其既有 `data-testid`（如 `extensions-tab-market`、`board-tab-<name>`）逐字保留，引用它的 e2e 无需改选择器即可定位

### Requirement: Toast v2 队列与严重度

Toast v2 SHALL 支持多槽堆叠（同屏上限 3，超出折叠入队）、`success/error/info` 三严重度、error 必可手动关闭且驻留时长不短于 success 与 info，并 SHALL 支持可选动作槽（如重试）。全局容器 SHALL 在应用根部单点挂载；页面接线属批③范围。

#### Scenario: 错误驻留可关

- WHEN 一条 error toast 与一条 success toast 先后弹出
- THEN 两者同屏堆叠、error 携关闭钮、error 自动消失时间不短于 success

### Requirement: ConfirmDialog 危险变体与焦点落位

ConfirmDialog SHALL 复用既有对话框的焦点陷阱/关闭还原契约；`danger` 变体的主确认钮 MUST 走 destructive 语义色，且打开时初始焦点 MUST 落在取消侧；键盘 Esc SHALL 等同取消。

#### Scenario: 焦点默认安全侧

- WHEN 任一 ConfirmDialog（含 danger 变体）被打开
- THEN 焦点位于取消按钮，回车默认路径不触发破坏性动作

### Requirement: StatesKit 三态语义

StatesKit SHALL 提供 Skeleton、EmptyState、ErrorState、**UnavailableState** 四件：Skeleton 的占位块 MUST 可与消费组件同形配置（治加载隐形）；EmptyState MUST 承载「下一步」动作槽（可为空但默认给引导文案）；ErrorState MUST 携带错误说明与重试动作槽；**UnavailableState MUST 表达「源不可得，非空非未接」，携带可选 `asOf` 与 `staleContent`（last-good）槽，并 MUST NOT 渲染为数值 0/「暂无」/「未连接」**。四件均按零硬编码文案律接收 props。

#### Scenario: 加载不再隐形

- WHEN 懒载抽屉或取数列表处于 pending
- THEN 渲染同形 Skeleton 而非空白或 null

#### Scenario: 空态给出路

- WHEN 列表数据为空
- THEN EmptyState 呈现原因说明与可执行下一步（动作或指引），而非裸「无数据」文本

#### Scenario: 不可得态不冒充空

- WHEN 取数源不可读（超时/5xx/未起/快照过期）
- THEN 渲染 UnavailableState 且明示「读不到 ≠ 空/未接」，可带 asOf 与 last-good
- AND MUST NOT 渲染 0、暂无、未连接

### Requirement: design-lint 棘轮门

仓库 SHALL 提供 design-lint 检查并入既有单测链：对 `web/src/pages/**` 与 `web/src/components/**`（共享原语目录豁免）扫描六类规则——`#hex` 色字面量、`rgba(` 直写、Tailwind 任意值色类、Tailwind 具名色阶（`bg-emerald-500` 之类：族名+数字档，主题 token 不带数字档故无歧义）、卡片/列表条目上的 `border-l-[2-9]`、`window.confirm(` 与裸 `confirm(` 调用。现存违规 SHALL 以「文件+规则→计数」的基线清单入账；变更集内文件出现基线之外的新违规 MUST 判红，基线内计数只允许随迁移下降（棘轮）。`- [var(` 类引用主题的任意值 MUST NOT 被误报。

**除单测链外，该检查 SHALL 同时由 CI 的 lint 作业以变更集模式执行**（见「棘轮门必须挂在 CI 上且失败即可见」）。两条执行路径并存：单测链跑全树兜底存量，CI 跑变更集挡住新增。

#### Scenario: 新债即红

- WHEN 一个未入基线的页面新增一处 `#hex` 色字面量并跑检查
- THEN 检查失败并指名文件与规则

#### Scenario: 存量不误伤

- WHEN 改动某已入基线文件但与违规处无关
- THEN 检查通过（计数未升）

#### Scenario: 主题引用豁免

- WHEN 页面使用 `bg-[var(--status-running)]`
- THEN 检查不报任意值色违规

### Requirement: Micro-labels are script-aware

外壳存在一类极小的「标签」文字：导航家族头（知识/构建/运行/接入）、设置分组头（常规/能力/管理）、项目切换器的当前项目标签、构建家族快捷行。此类角色 SHALL 收敛为单一语义微标签类 `micro-label`，MUST NOT 由各组件各自写字号/字距字面量。该类 SHALL 随文档语言分档，语言由 i18n 层已维护的 `<html lang>` 驱动：拉丁语种保持小体大写习语（≈11px、`uppercase`、轻微正字距）；`zh-CN` 与 `ja` SHALL 取更大字号（≈12px），MUST NOT 施加 `text-transform: uppercase`（对汉字无操作，只在他处增加噪声），MUST NOT 施加正字距。规则 SHALL 按角色生效而非按组件生效：同角色的未来标签自动继承，组件 MUST NOT 为这些角色重新引入字号字面量。中日文标签内混入拉丁缩写时，MUST NOT 以斜杠拼接成单一主标签（如 `工具 / MCP`），缩写 SHALL 退居次级位置（副标题/提示），或该标签只陈述单一语种的名称。本需求 MUST NOT 改变任何拉丁语种的渲染（英文 UI 为基准，不得位移）。

design-lint 棘轮 SHALL 承接该规则：在既有六类规则之外，对 `web/src/pages/**` 与 `web/src/components/**`（共享原语目录豁免）扫描微标签角色上的字号/字距/大小写字面量（`text-[10px]`、`text-[11px]`、`uppercase`、`tracking-wide` 直接写在标签元素上）。现存违规 SHALL 以「文件+规则→计数」的基线清单入账；变更集内文件出现基线之外的新违规 MUST 判红，基线内计数只允许随迁移下降（棘轮）。

#### Scenario: 中文家族头不加大小写与字距

- **WHEN** 文档语言为 `zh-CN`，侧栏渲染「知识/构建/运行/接入」家族头
- **THEN** 该标签以不超过 12px 的字号呈现，且计算样式无 `uppercase` 变换、无正字距

#### Scenario: 英文家族头维持小体大写习语

- **WHEN** 文档语言为 `en`，侧栏渲染同一家族头
- **THEN** 该标签维持约 11px、大写变换与轻微正字距，渲染结果与本需求落地前的英文 UI 逐项一致

#### Scenario: 运行时切语种即时重渲染

- **WHEN** 用户在应用内把语言从 `en` 切到 `zh-CN`（不刷新页面，`<html lang>` 随之更新）
- **THEN** 已挂载的微标签无需重载即按中文字档重渲染，字号变大且不再大写、不再加字距

#### Scenario: 硬编码字号即红

- **WHEN** 一个组件为微标签角色直接写 `text-[10px]` 或 `uppercase tracking-wide` 并跑 design-lint
- **THEN** 检查失败并指名文件与规则（未被基线覆盖的新违规判红）

#### Scenario: 混排标签不斜杠拼接

- **WHEN** 一枚标签同时承载中文词与拉丁缩写（如「工具」与「MCP」）
- **THEN** 该缩写不出现在以斜杠连接的主标签文本中，而是呈现于副标题或提示等次级位置，或主标签只显示单语种名称

### Requirement: 按钮尺寸标度与行内动作的唯二来源

`ui/button` SHALL 提供四档有形状按钮尺寸：`xs`（28px 高、12px 字）、`sm`（36px）、`default`（40px）、`lg`（44px）。页面与组件 MUST NOT 手写带内边距+边框/背景的按钮样式字符串来绕过该标度。

没有形状的行内文字动作（Call / Take over / Remove / 记住 / 重命名 之类）SHALL 使用语义类 `.inline-action`：最小命中高度 28px、无边框、hover 下划线、disabled 半透明。该类是本类动作的唯一合法来源。

判据两条并存：页面内**有形状的按钮**中原生 `<button` 计数为 0；行内文字动作**全部**携带 `inline-action` 类。MUST NOT 要求「原生 `<button>` 总数为 0」——行内文字动作本就该是裸 `<button>` + 语义类。

#### Scenario: 行内动作有最小命中区

- WHEN 在任一页面渲染卡片行动（如资源卡的「记住 / 标为正典 / 改 tags」）
- THEN 每个可点击元素的实测高度 ≥28px，且不出现可见边框

#### Scenario: 有形状的按钮不手写

- WHEN 在 `web/src/pages/**` 检索携带 `bg-primary`/`bg-destructive`/`border border-input` 且带 `px-` 类名的原生 `<button`
- THEN 命中数为 0（此类元素一律经 `ui/button`）

#### Scenario: 源码里的欠高控件即红

- WHEN 任一文件新增一处 `py-0.5` / `h-5` / `h-6` / `text-[10px]` 的硬编码控件尺寸
- THEN `design-lint` 的 `tiny-control` 规则判红并指名文件（28px 地板进机器判据，不只靠人看）

#### Scenario: 小尺寸仍在标度内

- WHEN 一个表单或工具栏需要比 `sm` 更小的确定态按钮
- THEN 使用 `size="xs"`，而不是 `h-7 px-2 text-xs` 之类的内联覆盖

### Requirement: 页面骨架全站一致

每一个站内页面（`/inbox`、`/knowledge`、`/resources`、`/memory`、`/agents`、`/channels`、`/tuning`、`/apps`、`/tasks`、`/flows`、`/fleets`、`/machines`、`/zhiyu` 及其详情路由）SHALL 经 `PageShell` 承载页头与正文留白：标题是第一阅读点、主行动右锚、筛选条位于页头之下且不得压过标题、正文在其内部滚动。

巨型页（`FleetsPage`、`ZhiyuRoomPage`）MUST 允许自有多栏 grid；判据是**页头与留白一致**，MUST NOT 要求 DOM 结构相同。

#### Scenario: 页头是第一阅读点

- WHEN 打开上述任一页面
- THEN 页面标题的视觉权重与位置高于同屏任何筛选条或工具条

#### Scenario: 跨页页头一致

- WHEN 在任意两个页面之间切换
- THEN 标题字号/页边距/主行动位置三者的实测值相同

### Requirement: 裸调色板归零，语义色只从状态别名取

页面与组件 MUST NOT 出现 Tailwind 具名色阶（`bg-emerald-500`、`text-amber-600`、`border-gray-300` 等）。语义映射 SHALL 为：

| 语义 | 令牌 |
|---|---|
| 正在进行 / 成功 / 已连接 | `success`、`status-running` |
| 待定 / 注意 / 近预算 | `warning`、`status-waiting` |
| 失败 / 删除 | `destructive`、`status-failed` |
| 中性文字与描边 | `muted-foreground`、`border` |
| 多系列计量 | `series-1..4` |

**例外**：表达第三方平台身份的固定品牌色（Telegram / 飞书 / 微信 / Slack 等图标）不是 UI 状态色，SHALL 以「文件+规则→计数」记入 `scripts/design-lint-baseline.json` 并注明理由，MUST NOT 通过排除文件来静默绕过。

#### Scenario: 具名色阶不可新增

- WHEN 任一页面的变更集新增一处 `bg-emerald-500`
- THEN design-lint 判红并指名文件与规则

#### Scenario: 品牌色记账而非排除

- WHEN 检查扫描到平台图标组件的品牌 hex
- THEN 该计数出现在 baseline 中并带一行理由，源文件仍被扫描

### Requirement: 棘轮门必须挂在 CI 上且失败即可见

`scripts/design-lint.mjs` SHALL 在 CI 的 lint 作业中被调用，且其非零退出码 MUST 让该作业失败。仓库 SHALL 暴露 `npm run design:lint`（全树，对 baseline）与 `npm run design:lint:changed`（仅变更集）两条入口；CI SHALL 使用变更集模式，全树模式 SHALL 挂在单测链里兜底。

仅「仓库里存在这个脚本」不构成满足：判据是**故意引入一处违规后，CI 作业红且日志指名该文件**。

#### Scenario: 门真的会挡住

- WHEN 在一个受扫描文件里故意写入一处 `#ff0000` 并推送
- THEN CI 的 lint 作业失败，日志指名该文件与 `hex-color` 规则

#### Scenario: 存量不误伤

- WHEN 改动一个已入 baseline 的文件但未新增违规
- THEN CI 通过（计数未升）

### Requirement: 路由懒载兜底是同形骨架

懒加载页面模块尚未就位时，外壳 SHALL 渲染与目标页同形的骨架（页头留白 + 正文占位），MUST NOT 只呈现一行加载文本或空白。骨架 SHALL 保持导航与内容列宽度不变，使模块就位时内容不发生横向或纵向跳动。

#### Scenario: 切到未载入的页面不塌成一行字

- **WHEN** 用户从任意页面导航到一个尚未加载的懒载页面
- **THEN** 内容区显示页头与正文的同形骨架
- **AND** 不出现一行单独的加载文本

#### Scenario: 骨架到内容不跳位

- **WHEN** 懒载模块加载完成、真实内容接管
- **THEN** 内容列的宽度与页头位置与骨架期间一致
- **AND** 导航栏不发生位移

### Requirement: 取数三态互斥，加载中不得宣布空态

每个取数面 SHALL 在任一时刻只呈现加载中、空态、内容三者之一。首次读取尚未返回时 MUST NOT 渲染空态文案或错误结论；空态与错误 SHALL 只在读取真正返回之后出现。

页面 SHALL 用一个显式的加载状态区分「还没答案」与「答案是空的」，而不是用空数组兼任两者。

#### Scenario: 首帧不闪假空态

- **WHEN** 用户首次打开一个列表取数面且请求仍在进行
- **THEN** 页面呈现同形骨架
- **AND** 不出现「还没有…」之类的空态文案

#### Scenario: 空态只在读取返回后出现

- **WHEN** 请求成功返回且结果为空
- **THEN** 页面呈现空态
- **AND** 该空态带一个可执行的下一步

### Requirement: 有缓存的面缓存优先并后台静默刷新

对带本地缓存的取数面，再次进入时 SHALL 先用上次成功的形状渲染，再在后台刷新；刷新期间 MUST NOT 清空内容或替换为骨架。后台刷新失败时 SHALL 保留已显示的数据，并按既有降级规则处理，MUST NOT 用错误态覆盖可用内容。

无缓存可用的首次进入 SHALL 按「取数三态互斥」走骨架。

#### Scenario: 热载秒开不闪骨架

- **WHEN** 用户带着上一次的成功缓存重新进入该面
- **THEN** 页面立刻呈现缓存内容
- **AND** 后台刷新期间不出现骨架闪烁

#### Scenario: 后台刷新失败保留旧数据

- **WHEN** 缓存已渲染而后台刷新请求失败
- **THEN** 已显示的内容不被清空或替换为错误态
- **AND** 失败只按该面既有的静默降级方式记录

### Requirement: 列表与表单型工作面 SHALL 经共享壳层渲染页头

壹座的列表与表单型工作页 SHALL 经共享壳层 `PageShell` 的默认变体渲染页头与标题；页面 MUST NOT 自行书写游离的 `<h1>` 字号/间距或 `mx-auto max-w-* p-6` 式自铺外壳。壳层 SHALL 透传 `data-testid`（含 `titleTestId`），迁移 MUST NOT 改名或删除既有 e2e 锚点。

画布型面（主对话、房间、工作室、舰队等）**不在本条强制范围**：它们各自持有连贯的自定义画布 chrome（可编辑标题、单菜单、状态条），强行套列表骨架会产生布局回归（见 design D7）。壳层另提供 `full-bleed` 变体供这类面在需要时共享 chrome。

#### Scenario: 列表型面走默认骨架

- WHEN 一个取数列表面（如模型、系统状态、追踪）渲染
- THEN 其标题来自壳层的统一标题位，主动作位在其右侧，过滤/次级控件位于页头之下而非之上

#### Scenario: 不留游离页头

- WHEN 在 `web/src/pages` 检索列表/表单型面的裸标题字号类
- THEN 这些面不存在绕过壳层手写页头的实现

### Requirement: 共享壳层 SHALL 提供 full-bleed 画布变体

共享壳层 SHALL 提供 `full-bleed` 变体：一行窄头（可选返回、标题、副标题/状态、右侧动作）叠加一个**不内建滚动**的 `flex-1 min-h-0` 内容槽。采用该变体的面 MAY 由其内容槽自己掌管滚动与多栏，壳层 MUST NOT 强加滚动容器或双滚动条。

#### Scenario: 内容槽不抢滚动

- WHEN 一个面采用 `full-bleed` 变体且其内容自带内层滚动
- THEN 壳层内容槽不产生第二个滚动区，内层滚动行为不变

### Requirement: 壳层渲染的标题刻度 SHALL 唯一

经壳层渲染的页头，其标题、分区标题、micro-label SHALL 各取壳层内钉死的一档（标题 `text-xl`、分区标题 `text-sm` 弱色、micro-label `text-[11px]` 大写扩字距）。字号 MUST NOT 是页面的自由量——页面经壳层只提供内容，不提供字号档位。

#### Scenario: 两页同刻度

- WHEN 任意两个经壳层渲染的工作面的页头标题被并排检查
- THEN 二者字号、字重、行高一致，取自同一档

### Requirement: 经壳层渲染的取数面 SHALL 三态齐备

每个经壳层渲染的取数面在加载、无数据、出错时 SHALL 经 `StatesKit` 渲染同形骨架、解释性空态（带下一步）、与可重试错误态；MUST NOT 长时间空白、裸「无数据」文案，或懒载 `fallback={null}`。

#### Scenario: 加载同形

- WHEN 该面正在取数
- THEN 渲染与真实内容同形的 Skeleton，而非空白或 null

#### Scenario: 空态给出路

- WHEN 该面数据为空
- THEN 呈现原因说明与可执行下一步，而非裸「无数据」

#### Scenario: 错误可重试

- WHEN 该面取数失败
- THEN 呈现错误说明与重试控制，且不清空整个视图

### Requirement: A shared component holds on every host it renders in

A component that renders in more than one product host (the 壹座 workbench and the FACET standalone site, or the mini-program) SHALL satisfy the foundation contract on every host. A change made for one host MUST NOT introduce a host-conditional visual or interaction branch that only that host receives; when a surface needs a different presentation, the difference SHALL live in the host's shell, not in the shared primitive.

#### Scenario: no host-only visual branch

- **WHEN** a shared primitive or packs/studio/console component renders in both the 壹座 workbench and the FACET site
- **THEN** no unregistered host-conditional styling changes its appearance between the two hosts

#### Scenario: both hosts are accepted

- **WHEN** a shared component is refined
- **THEN** the change is verified on both product hosts before release, and a failure on either host blocks the change

#### Scenario: host-specific needs stay in the shell

- **WHEN** one host needs a presentation the other should not inherit
- **THEN** the difference is implemented in that host's shell or wrapper, not by forking the shared component's visual rules

### Requirement: Shared-component refinements keep the foundation gates green

A refinement that touches shared primitives, packs surfaces, the studio page, or console components SHALL keep the foundation's automated gates green: locale parity across the five locales, shell-label guards where they apply, and the design lint ratchet. Clearing a gate by widening a baseline or registering an exception SHALL be treated as a behavior change, not a formatting fix.

#### Scenario: gates stay green after a shared refinement

- **WHEN** a shared component is refined and released
- **THEN** locale parity, the applicable label guards, and the design lint ratchet all pass without new baseline exceptions

#### Scenario: a baseline change is deliberate

- **WHEN** a refinement would require widening a lint or label baseline
- **THEN** that widening is recorded with its reason in the change, not added silently to make the gate pass

### Requirement: 对话面纳入唯一原语层

对话的视觉名词（消息气泡、活动组、工具块、问询卡、提案卡、composer 外壳、欢迎态）SHALL 属于共享原语/对话套件层，与 Card、StatusPill、Tabs、StatesKit 同等对待；页面或宿主 MUST NOT 手写这些名词的第二实现。

#### Scenario: 手写气泡被判为债务
- **WHEN** 某页面新增一段自写的消息气泡或问询卡标记
- **THEN** 设计闸把该文件计入债务并阻止新增

#### Scenario: 原语升级全员生效
- **WHEN** 对话套件修正气泡或活动组的一个缺陷
- **THEN** 所有接入宿主在升级后同时获得该修正，无需逐面修改

### Requirement: 对话语义 token 与主题注入

设计系统 SHALL 提供对话面的语义 token（至少含对话强调色、用户气泡填充、活动块表面、工具三态色），并 MUST 与既有状态/系列 token 一样以成对的亮暗值定义。宿主 SHALL 只能通过注入 token 值改变品牌色，MUST NOT 在对话组件内写死颜色或另开主题分支。

#### Scenario: 强调色合法替换
- **WHEN** 万星注入其品牌强调色
- **THEN** 对比度闸对亮暗两态均判定通过；组件内无硬编码颜色

#### Scenario: 第二种暗色机制被拒绝
- **WHEN** 某对话面以 URL 参数或局部开关切换暗色
- **THEN** 设计闸/评审判为违例，必须回落到 `color-scheme` 机制

### Requirement: 状态徽标的「未知」与「中性」MUST 可分

`StatusKind` SHALL 含 `unknown` 与 `neutral` 两种且 MUST NOT 合并：`unknown` = 状态不可得（读不到/快照过期/源未答），`neutral` = 读到且无特别状态。`asStatusKind()` 对无法识别的值、`null`、`undefined` 的兜底 SHALL 为 `unknown`（非 `neutral`）。`StatusPill` MUST 以可区分于 `neutral` 的视觉（带「状态未知」label，色/形态不单表意）渲染 `unknown`；MUST NOT 把未知显式映射为 `neutral` 或自造第六色。

#### Scenario: 未知不等于正常

- WHEN 某条目的状态不可得（源未答/Snapshot 过期）
- THEN 徽标渲染 `unknown`（带「状态未知」label，视觉可区分于 neutral）
- AND 不渲染成 neutral 的普通灰

#### Scenario: 读到正常仍是 neutral

- WHEN 某条目状态读到且无特别状态
- THEN 渲染 `neutral`（非 `unknown`），二者不混
