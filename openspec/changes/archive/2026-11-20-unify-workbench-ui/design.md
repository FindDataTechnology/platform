## Context

`DESIGN.md` 已经是完整答案（Night Workbench、一把灯、四种状态别名、`ui/` 原语层、棘轮闸）。
本轮**不新建世界，只让 13 个页面服从已声明的世界**——refinement，不是 redesign。

实读现状（2026-11-19，生产登录态）：

- `ui/button.tsx` 只有 `default(40) / sm(36) / lg(44) / icon(40×40)` 四档；**没有行内档**。
  页面于是手写 `px-2 py-0.5 text-xs`（约 22px 高），或干脆 `px-2 py-1`（约 26px）。
  `/resources` 一页 452 个 button 中 379 个 < 28px。
- `PageShell` 存在且被 8 个页面用；**`FleetsPage`(2593) / `TasksPage`(851) / `ResourcesPage`(814)
  / `MachinesPage`(767) / `DocumentsPage`(758) / `BotsPage`(724) / `MemoryPage`(543) 全部自写页头**。
- 裸调色板 144 处，其中 `extensions/` 三个 Dialog 占 55 处、`ActionCard` 15、`fleet/` 两个 25。
- `design-lint.mjs` 有 7 条规则、棘轮语义、baseline；**但没有任何调用点**（CI / pre-push /
  package.json 全无引用）。它一跑就 exit 1。
- 生产 `/api/input-requests` 404（`page.fetch` 直打实证），`/fleets` 首屏因此写「读取失败：HTTP 404」。
- `/machines` 首屏 20.9 秒才有内容（同期 `/inbox` 2.6s、`/resources` 2.0s）。

## Goals / Non-Goals

Goals：
- 行内动作有唯一合法来源，最小命中区 ≥28px；有形状的按钮全部走 `ui/button`。
- 13 个页面共用一套页头骨架。
- 裸调色板归零，语义颜色只从 `status-*` 取。
- 每个空态都有一个主行动。
- 闸挂在 CI 上，红了真会挡住构建。

Non-Goals：
- 不改 `DESIGN.md` 的世界（不换色、不换骨架理念、不引 webfont）。
- 不改交互语义、路由、数据契约。
- 不重写巨型页内部（`FleetsPage` 只换骨架与词汇）。

## Decisions

**D1：补 `xs` 档到 `ui/button`，而不是加一个新组件。**

`size: "xs"` = 28px 高 / `px-2` / 12px 字 / 6px 圆角。理由：现有四档都是「有形状的按钮」，
缺的是**有形状的小按钮**（卡片行动、筛选 chip 的确定态）。加一档是标度内的扩展；
新建 `InlineButton` 组件会让同一件事有两个名字。

**D2：行内文字动作定义为 `.inline-action` 语义类，不走 `Button`。**

Call / Take over / Remove 这类是**没有形状的文字动作**（`redesign-zhiyu-surfaces` 3.2 已判过）。
它们需要的是：最小 28px 命中区、无边框、hover 下划线、disabled 半透明。
`Button` 带 padding 与背景语义，塞进去会多出一圈边框。这一类已经在智语三页落地，
本轮把它推广到全站并把类定义补进 `globals.css`。

判据不是「原生 `<button>` 计数为 0」——那是错的判据（上一轮已踩）。判据是：
- 有形状的按钮：`grep -c "<button"` 在页面里为 0（全部走 `Button`）
- 行内动作：全部带 `inline-action` 类

**D3：`PageShell` 是全站页头的唯一形态；巨型页允许自己的内部分区。**

`PageShell` 契约是「页头 + body 内滚动」。`FleetsPage` 是三栏、`ZhiyuRoomPage` 是三栏，
用 `PageShell` 承载页头与留白，内部 grid 不动（与 `redesign-zhiyu-surfaces` D2 同一条判据：
页头与留白一致，非 DOM 相同）。

**D4：裸色按语义归位，不做一对一换色。**

| 现用 | 归到 | 判据 |
|---|---|---|
| `amber-*`（警示/待定/近预算） | `warning` | 语义是「注意」，不是「失败」 |
| `emerald-*` / `green-*`（成功/已连） | `success` / `status-running` | |
| `red-*`（失败/删除） | `destructive` | |
| `blue-*`（刻意非 lamp 的蓝） | `primary` | `One Lamp Rule`：蓝只表示「正在进行」 |
| `gray-*` / `slate-*` | `muted-foreground` / `border` | |
| 多系列图表 | `series-1..4` | `Series Ramp Rule` |

例外必须记账：`BotPlatformIcons.tsx` 的 23 处 hex 是**平台品牌色**（Telegram 蓝、飞书青、
微信绿），这类不是 UI 状态色，是第三方标识。处置：列入 baseline 并注明理由，不改。

**D5：闸挂在 CI 的 `lint` 作业，用 `--changed` 模式。**

`node scripts/design-lint.mjs` 全树扫描对存量债会一直红；`--changed` 只看本次改动，
配合 baseline 的只降语义，既能挡住新增又不会因为存量红。全树扫描保留在 `test:unit` 里
（`DESIGN.md` 写的是「via npm run test:unit」，实际没挂——本 change 把它实现）。

**D6：两个真 bug 单独立任务，不与样式混。**

`/api/input-requests` 404 与 `/machines` 慢是功能/性能问题，混在视觉 change 里会让
「改了什么」说不清。列在 tasks 末尾，各自带独立判据。

## Risks / Trade-offs

- **[144 处换色是本轮最大面]** → 按文件分批、每批可 grep 验（`grep -c` 目标为 0）；
  每批独立提交，可单独回滚。
- **[巨型页接 PageShell 会动布局]** → 只换外层容器与页头，内部 grid/滚动区不动；
  每页改完立刻截图对照（浅/暗各一张）。
- **[`--changed` 模式可能漏掉存量]** → baseline 的只降语义 + `test:unit` 里的全树扫描兜底。
- **[品牌色被误判为违规]** → D4 的例外条款写进 baseline 注释，不静默排除文件。
- **[空态加主行动会引入新文案]** → 全部走 locale 文件（五语），`check:locales` 把关。

## Migration Plan

1. 补 `ui/button` 的 `xs` 档 + `.inline-action` 到 `globals.css`（其余都依赖它）。
2. 裸色按文件分批归位（`extensions/` → `fleet/` → `packs/` → `pages/`），每批可 grep 验。
3. 13 个页面接 `PageShell` + 按钮/行内动作换源。
4. 空态补主行动。
5. 闸接进 CI（`package.json` 加 `design:lint`，`ci.yml` 的 lint 作业调用）。
6. 两个真 bug 单独立项修。
7. 回滚：每批独立提交；视觉层无数据迁移。闸接上后回滚需同时回滚 baseline。

## Open Questions

- `BotPlatformIcons` 的品牌 hex 要不要抽成 `--color-brand-*` 令牌？——**本次不做**。
  品牌色不该进设计令牌（它不随主题变、也不表达状态），进 baseline 记账即可。
- `/machines` 慢是接口还是渲染？——**先测再定**，不在这份 design 里拍板。
