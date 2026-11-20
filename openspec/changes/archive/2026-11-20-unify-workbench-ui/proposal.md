## Why

用户原话：「现在很多页面的ui丑的离谱，连按钮都没办法解决好」。

`DESIGN.md` 已经把世界定义得很清楚（Night Workbench：一套 `light-dark()` 令牌、四种状态别名、
一个 `ui/` 原语层、一把棘轮闸）。问题是**13 个页面各写各的**，系统只活在文档里。

实测（2026-11-19，生产 `platform.finddatatech.cloud`，登录态逐页量）：

| 症状 | 证据 |
|---|---|
| **按钮没有最小尺寸** | `/resources` 一页 **452 个 button，379 个高度 < 28px**；侧栏「默认项目」16px 高 / 12px 字；卡片行动（记住/标正典/改 tags/下载/重命名/删除）全是 **22px** |
| **页面骨架没统一** | 只有 8 个页面用 `PageShell`；`FleetsPage`(2593 行)、`TasksPage`、`ResourcesPage`、`MachinesPage`、`DocumentsPage`、`BotsPage`、`MemoryPage` 全部自写页头 |
| **裸调色板 144 处** | `extensions/*Dialog`(19+17+11+8)、`ActionCard`(15)、`fleet/RunTimeline`(13)、`InspectorDrawer`(12) |
| **棘轮闸从未执行** | 全仓 grep `design-lint` → 只有它自己和 baseline；`.github/workflows/*.yml` **0 命中**、`.githooks/pre-push` 0 命中、`package.json` 无条目。跑一次直接 **exit 1**（3 个新增违规） |
| 空状态无出路 | `/flows`「还没有卡片」+ 一句说明，没有主行动；`/tasks` 空态把模板按钮塞在中段文字里 |

前一轮 `redesign-zhiyu-surfaces` 只覆盖智语三页，且我在其 5.2 记了「已挂 CI」——**那是假绿，本 change 一并更正**。

## What Changes

- **补一个 `xs` 尺寸到 `ui/button`**，并把「行内文字动作」定义为 `.inline-action`（最小 28px 命中区，
  无边框、hover 下划线），二者是行内动作的唯一合法来源。页面里 144 个手写按钮字符串换掉。
- **13 个页面接入 `PageShell`**：标题是第一阅读点、动作右锚、筛选在页头下方、正文自身滚动。
- **裸调色板归零**：语义走 `status-*` 别名，`amber→warning`、`emerald→success`、`red→destructive`；
  多系列走 `series-1..4`。棘轮 baseline 只降不升。
- **空状态给下一步**：每个空态是一个 `EmptyState`（说明原因 + 一个主行动）。
- **把棘轮闸真正接上**：`lint` 作业里跑 `node scripts/design-lint.mjs`，红了构建失败。
- **顺手修两个真 bug**（不是样式）：`/api/input-requests` 在生产 404（`/fleets` 首屏明写
  「读取失败：HTTP 404」）；`/machines` 首屏 20.9 秒无内容。

非目标：
- 不改任何交互语义、路由、数据契约、文案含义。
- 不换设计语言 —— `DESIGN.md` 已是答案，本轮是**让代码服从它**。
- 不重写 `FleetsPage` 这类巨型页的内部结构，只换骨架与按钮/颜色词汇。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `web-design-system`：「一个底座、多个页面」从声明变成可执行判据 —— 新增按钮尺寸标度、
  行内动作的唯一来源、空态必须带出路、棘轮闸必须挂在 CI 上（并给出可验证的失败证据）。

## Impact

- `web/src/components/ui/button.tsx`（补 `xs`）、`web/src/styles/globals.css`（`.inline-action`）
- 13 个页面 + `components/{extensions,fleet,packs,tuning}/*` 的裸色与手写按钮
- `scripts/design-lint.mjs` 的调用点（`package.json` / `.github/workflows/ci.yml`）
- `scripts/design-lint-baseline.json`（只降）
- `openspec/changes/redesign-zhiyu-surfaces/tasks.md` 5.2 的假绿记录（更正）
