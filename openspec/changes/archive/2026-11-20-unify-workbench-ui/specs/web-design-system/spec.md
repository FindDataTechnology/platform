## ADDED Requirements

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

## MODIFIED Requirements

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
