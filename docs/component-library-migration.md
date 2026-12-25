# 旧原语迁移映射（component-library-base-ui）

`web/src/components/ui/` 下的 25 个原语（19 个建库时旧原语 + DS atoms 落地后新增的 6 个转发层）逐项给出去处：换成 `@finddatatechnology/facet-components` 的导出，或明确「保留原语」。转发到 `@ds/atoms/*` / `@ds/blocks/*` 的文件由闸沿 re-export 解到真实现再核对导出符号。

这张表是**机器真源**：`node scripts/check-migration-map.mjs` 读表格、读 `packages/facet-components/src` 的真实导出、读 `web/src/components/ui` 的真实文件，三向对拍。缺一项、写错一个符号、处置与理由自相矛盾都会非零退出并点名。

## 怎么读这张表

- **处置**（四列里的第 3 列）
  - `replace`：整件换成新库导出，迁移后页面不再 import 这条旧原语。
  - `partial`：新库承接其中一部分形态，剩下的形态保留旧原语，备注写清保留的是哪一块。
  - `keep`：新库没有对应能力，原语留在 `web/src/components/ui/`；它会被冻结（`scripts/design-lint.mjs` 的 `frozen-old-primitive` 拒绝**新增**引用），既有引用只减不增。
- **目的地**写成 `<子路径>:<导出符号>`，子路径取 `packages/facet-components/package.json#exports` 里去掉 `./` 的键（`ui-states`、`form-dialog`、`filter-bar`、`dashboard-grid`、`master-detail`、`data-table`、`data-hooks`）。一个子路径可跟多个符号，逗号分隔。`keep` 行写 `—`。
- **目的地符号必须是库里真实导出的名字**：改库（改名/删导出）就得同一次改动里改这张表，否则闸红。
- **导出符号**列是旧文件自己导出的名字，闸会去 `web/src/components/ui/<file>` 里核对，文件改名导出后不同步也会红。

## 映射表

<!-- migration-map: total=25 replace=3 partial=1 keep=21 -->

| 原语文件 | 导出符号 | 处置 | 目的地 | 备注 |
| --- | --- | --- | --- | --- |
| button.tsx | Button | keep | — | 新库不提供按钮件：动作入口走 ActionMenu / BulkActionBar，表单内按钮由 FormDialog 自带；宿主页面内的按钮保留本地件 |
| card.tsx | Card | keep | — | 通用卡面属宿主表面层；仪表盘容器换 DashboardGrid 的 widget 槽、详情面换 MasterDetail 的 detail 面，裸 Card 保留 |
| checkbox.tsx | Checkbox | keep | — | DS 原子件转发层（实现唯一在 `@ds/atoms/checkbox`）；新库把复选框收进 FormDialog 的 FieldDef，未导出独立控件，保留本地原子件 |
| color-input.tsx | ColorInput | keep | — | DS 原子件转发层（实现唯一在 `@ds/atoms/color-input`）；新库未提供取色控件，保留本地原子件 |
| confirm-dialog.tsx | ConfirmDialog | replace | ui-states:ConfirmDialog | 语义一一对应（title/description/confirm/cancel + danger 变体）；入参换成 resolveConfirmConfig 的形状，挂载点从本地 Dialog 换 Base UI |
| dialog.tsx | Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription | keep | — | 包内 Dialog 只作为 FormDialog / ActionMenu 的内部件（Base UI 实现）未导出；需要裸 Dialog 的页面暂留本地件 |
| file-input.tsx | FileInput | keep | — | DS 原子件转发层（实现唯一在 `@ds/atoms/file-input`）；新库未导出文件选择件，保留本地原子件 |
| icon.tsx | Icon | keep | — | 图标名到 lucide-react 的映射属宿主图标层，新库不承接图标集 |
| input.tsx | Input | keep | — | 表单内的文本框由 FormDialog 的 FieldDef(type="text") 渲染；页面内联输入框保留本地 Input |
| label.tsx | Label | keep | — | FormDialog 自己渲染 label 与 aria 关联；独立 Label 保留 |
| page-shell.tsx | PageShell | keep | — | 页面骨架（标题层级与间距）属宿主布局；新库只出内容件（DataTable / MasterDetail / DashboardGrid），不出壳 |
| prompt-dialog.tsx | usePromptDialog | replace | form-dialog:FormDialog | 单字段 + 取消/确认的 prompt 就是 form-dialog 的一字段最小形态；调用点从 hook 换成受控 FormDialog |
| radio.tsx | Radio | keep | — | DS 原子件转发层（实现唯一在 `@ds/atoms/radio`）；新库未导出独立单选框，保留本地原子件 |
| range.tsx | Range | keep | — | DS 原子件转发层（实现唯一在 `@ds/atoms/range`）；新库未导出滑块控件，保留本地原子件 |
| route-skeleton.tsx | RouteSkeleton | replace | ui-states:LoadingState | 路由兜底 = LoadingState(type="full")，骨架块的 shimmer 已由 ui-states 的 Block 承接 |
| select.tsx | Select | keep | — | 筛选下拉由 FilterBar 的 FilterDef(type="select") 承接、表单内下拉由 FormDialog 的 FieldDef(type="select") 承接；独立原生 Select 保留 |
| site-mark.tsx | SiteMark | keep | — | 文字字标是品牌件（线标/父印），不属于工作面板组件库 |
| states-kit.tsx | Skeleton, SkeletonList, EmptyState, ErrorState, UnavailableState | partial | ui-states:EmptyState, ErrorState, LoadingState | 空/错/载四态由 ui-states 承接（Skeleton 对应 LoadingState(type="table"/"list")）；UnavailableState 的「无权限」形态与 SkeletonList 的多行截面新库未导出，暂留本地 |
| status-pill.tsx | StatusPill | keep | — | 状态色的唯一载体，绑定 `@/lib/statusTokens` 的站点状态词表；新库不含状态色域 |
| switch.tsx | Switch | keep | — | 开关是表单控件，新库把控件渲染收进 FormDialog 的 FieldDef，未导出独立 Switch |
| table.tsx | Table | keep | — | DS 原子件转发层（实现唯一在 `@ds/atoms/table`）；新库数据面走 DataTable，裸 Table 原子件保留 |
| tabs.tsx | Tabs | keep | — | 页面内分段切换属宿主导航；FilterBar 的预设段只覆盖筛选语义；tabFocusStep 的键盘规则继续由测试守着 |
| textarea.tsx | Textarea | keep | — | 表单内多行由 FormDialog 的 FieldDef(type="textarea") 承接；页面内联多行框保留 |
| toast.tsx | showToast, dismissToast, useToasts, ToastV2Host, TOAST_TTL, TOAST_MAX_VISIBLE | keep | — | 新库没有瞬时反馈面（toast 属宿主外壳）；`@/lib/toastCore` 的队列规则（TTL / 最多 3 条 / 去重）保留 |
| tooltip.tsx | Tooltip | keep | — | 包内 Tooltip 是 Base UI 的内部件（供 ActionMenu 等用）未导出；宿主 tooltip 保留 |

## 迁移做法（三条 replace）

`replace` 的三项从整包或子路径导入，主题仍只靠宿主注入 CSS 变量：

```tsx
import { ConfirmDialog, LoadingState } from "@finddatatechnology/facet-components/ui-states"
import { FormDialog } from "@finddatatechnology/facet-components/form-dialog"
```

- `ConfirmDialog`：拿旧 `ConfirmDialog` 的 title/description 直接换；危险操作用 `resolveConfirmConfig` 的 danger 变体。
- `FormDialog`：单个文本字段即「prompt」——`fields: [{ name, type: "text", label }]`，`onSubmit` 返回 `FormValues`。
- `LoadingState`：路由 suspense 兜底传 `type="full"`；表格/列表骨架传 `type="table" | "list"` 并给 `rows`。

`keep` 的 21 项不写迁移代码，只作两条纪律：**不再新增引用**（design-lint 会点名越界文件）、**不再扩写 API**（要加能力先提 `packages/facet-components` 的 change，别在冻结件上长）。

## 闸做什么（`scripts/check-migration-map.mjs`）

| 检查 | 红的样子 |
| --- | --- |
| 文件覆盖 | `web/src/components/ui` 有文件却没有映射行 → `missing-entry`；同一文件两行 → `duplicate-entry`；映射行指向不存在的文件 → `orphan-entry` |
| 导出符号 | 行里写的符号在旧文件里不存在（改名/删除没同步）→ `export-not-found` |
| 处置合法性 | 处置不在这三种里 → `mode-invalid`；`keep` 却写了目的地 → `keep-has-destination`；`replace`/`partial` 目的地为空 → `destination-empty` |
| 目的地真实 | 符号不在 `facet-components` 的公共导出面上 → `unknown-destination`；符号存在但不属于写的那个子路径 → `destination-subpath-mismatch` |
| 自相矛盾 | `keep` 的符号名与新库导出的名字撞车（库里其实有）→ `keep-but-exported` |
| 备注与汇总 | 备注空 → `note-empty`；`partial` 备注太短（说不清保留什么）→ `partial-note-thin`；表格上方的 `<!-- migration-map: total=… -->` 与实际行数/处置计数不符 → `marker-drift`；标记漏写某个计数（如只写 `total`/`replace`/`keep`，漏了 `partial`）→ `marker-missing-key`（漏掉的键，那条处置怎么漂都没人看得见） |

退出码：`0` 全绿 / `1` 有违规（逐条点名并给文档行号）/ `2` 判不出（文档、旧原语目录或包源码读不到）。

负例内嵌在闸自己的 `--self-test` 里（本卡改动白名单只有这两个文件，`scripts/test-*.mjs` 不在白名单、新建也进不了车道）：`node scripts/check-migration-map.mjs --self-test` 用**真实文档 + 真实源码**构造「删一行 / 改坏目的地 / keep 撞车 / 重复行 / 汇总漂移」等负数，每条都断言闸红并点出名字。真实数据的红绿对照记录写在 `openspec/changes/component-library-base-ui/tasks.md` 的 6.1 条目。
