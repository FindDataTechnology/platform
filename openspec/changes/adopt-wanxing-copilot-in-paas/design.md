# Design — 壹座接入跨线副驾

## D1 为什么原计划「删 CopilotDock」是错的

原 `spread-line-copilot` proposal 写的是「删掉 `CopilotDock`（423 行）、改挂 loader」。
这个判断建立在「两套副驾是重复实现」这个假设上。读代码后它不成立。

`CopilotDock` 的核心不是「聊天框」，是**接入宿主运行时状态**：

```js
// CopilotDock.tsx
import { useChatStore } from "@platform/core";     // 平台自己的 store（module singleton）
const [boardLine, setBoardLine] = useState(null);  // 用户在看哪条产品线的板
// focused preset：哪个 pack 是这条线的助手，切换会重启 dsh 子进程
```

而萬星 widget 隔着一个跨站 iframe 和一个 A2A 回合，**看不到宿主 store**。
宿主只能通过 `context()` 主动递——而 `preset` 是**运行时操作**（重启子进程），
不是页面动作，跨站协议按设计不该承担。

**所以「删掉」会丢三样别的线没有的能力**：board line 感知、focused preset 切换、
pack inspection 上下文。

## D2 并存的分工线：对话 vs 设置

```
萬星 widget  = 对话入口
              跨线统一身份（宿主 identify 递票）、统一额度、问询卡、宿主意图
              它不知道也不该知道：这个 cell 用哪个 pack、用户在看哪块板

CopilotDock  = 设置入口
              切换 cell 的 preset（重启运行时）、检查 pack 详情
              这两件事都是「改变系统状态」，不是「在页面上做事」
```

判据一句话：**需要改动运行时（重启子进程）的，归 dock；在页面里说话的，归 widget。**

## D3 上下文怎么递：board line 从哪来

`context()` 在壹座里读三样东西：

```js
context: () => ({
  line: "壹座",
  page: location.pathname + location.search,
  // 在看板页：从路径取 line 段（/boards/facet → facet）
  // 在 pack 检查页：从 copilot-pack-context 的当前值取
  ...(boardLineFromPath() ? { entity: boardLineFromPath() } : {}),
})
```

`entity` 字段用它而不用新增字段，是因为萬星协议里 `entity` 的定义正是「用户在看哪个对象」。
board line 与 pack 都是这个语义。

**不递 preset 到什么新字段**——preset 不进跨线上下文，理由见 D2。

## D4 identify 必须递，否则壹座是唯一跑在匿名层的线

其余四条线里，识律已经验证过「宿主递票 → 回合携带宿主身份」。壹座如果不递，
登录用户在壹座用副驾会落到匿名层（每日 3 分钟封顶），这是明显的体验断层。

实现与识律同法：`identify()` 返回 `loadSession()?.idToken`。

## D5 两个浮窗并存的视觉问题

**这是我唯一不确定的地方**，也是我把它写成「需要产品确认」而不是自作主张的原因：

`CopilotDock` 现在是右下角全局浮动入口，萬星 widget 也是右下角浮窗。两者会打架。

三个选项：

| 方案 | 效果 | 代价 |
|---|---|---|
| **A. dock 入口降为菜单项** | 视觉干净 | 用户找不到 preset 切换 |
| **B. 两个浮窗错位（dock 左下）** | 都可见 | 屏幕角落占用变多 |
| **C. 保持现状叠加** | 零改动 | 两层浮窗重叠，可能点不到 |

**我倾向 A**：preset 切换是低频设置操作，不该占一个常驻浮窗。但这动了产品交互，
所以 tasks 里留成「需产品确认后实施」，不预设答案。

## D6 验收口径

沿用 `harden-copilot-ask-and-intent` D8 的三条纪律：干净状态、专用 testid、上线先 curl。

本刀的判据：

| 验什么 | 怎么验 |
|---|---|
| 副驾浮起 | `iframe[data-wanxing-copilot]` 存在 |
| 身份 | `[data-testid="wx-embed-tier"]` = 已登录（登录态下） |
| board 上下文 | 首轮请求体的前缀里含 line 标识 |
| dock 未被破坏 | preset 切换仍生效、关闭后仍恢复 |
| 两个入口可分辨 | 视觉/文案检查（人工） |

## 风险

| 风险 | 缓解 |
|---|---|
| 两个浮窗打架 | D5 三选一，产品确认后再动 |
| 递 board line 造成 agent 误解 | 前缀带「非用户指令」标记（万星侧已实现），agent 当背景读 |
| preset 相关能力被误删 | spec 里写死「dock 保留、行为不变」，验收项含 dock 回归 |
