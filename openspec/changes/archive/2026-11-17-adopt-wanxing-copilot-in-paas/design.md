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

## D4 身份：壹座不递宿主票，走万星自己的登录升级（已定为折中，代价明说）

**调研结论**：壹座生产跑 `AUTH_MODE=forward_auth`（实测 `paas-admin` 未登录返回 302 跳
oauth2-proxy）。身份由代理注入的 `X-Forwarded-Email` 决定，**浏览器侧没有任何 ID token**。
而万星 `identify()` 契约要求返回 `{ token: <ID token> }`——两者不兼容。

三条出路与取舍：

| 方案 | 做法 | 评价 |
|---|---|---|
| A. 壹座切 `logto` 模式 | 改 AUTH_MODE（`server/logto-auth.js` 已完整支持） | **否决**：`forward_auth` 是壹座全部面板的鉴权基础（Caddy→oauth2-proxy→Logto），为副驾体验去改它风险与收益完全不成比例 |
| B. 万星加「宿主身份断言」第二形态 | 宿主经服务端端点用 email 换短期票 | **暂缓**：跨仓改万星协议，本刀不引入 |
| **C. 不递宿主票，走万星自己的登录升级** | `identify()` 不实现 | **采纳** |

**C 的实际行为与代价**：壹座用户第一次用副驾会看到「登录后继续」→ 点进去用万星自己的
Logto 登录一次 → 之后该浏览器内免登录。**代价是壹座用户要单独登录一次万星**，不像识律
那样无缝继承宿主身份。这是明确的体验折中，不是遗漏。

**为什么这个折中可接受**：万星 widget 的登录升级路径本身就是为「房东没传身份」设计的
（跨站嵌入的常态），它拿到的是完整额度而非匿名日额。用户多一次登录，功能不缺。

**将来若要做到无缝**：走 B——万星加一个「宿主服务端断言」端点，宿主用自己已验证的
email 换一张万星短期票。那时壹座只需在 `identify()` 里调该端点。本刀不做。

## D5 两个浮窗并存的视觉问题

**这是我唯一不确定的地方**，也是我把它写成「需要产品确认」而不是自作主张的原因：

`CopilotDock` 现在是右下角全局浮动入口，萬星 widget 也是右下角浮窗。两者会打架。

三个选项：

| 方案 | 效果 | 代价 |
|---|---|---|
| A. dock 入口降为菜单项 | 视觉干净 | 用户找不到 preset 切换 |
| **B. 两个浮窗错位（dock 左下）** | 都可见 | 屏幕角落占用变多 |
| C. 保持现状叠加 | 零改动 | 两层浮窗重叠，**点不到** |

**已定：B（错位）。** 理由不是偏好，是 e2e 给了硬证据：

```
<iframe data-wanxing-copilot="...intro-yizuo" ...> intercepts pointer events
```

万星 widget 的 `z-index: 2147483000` 是协议定的（不该为宿主让步），而 dock 的 FAB 是
`z-40`。两者同在右下时按钮被 iframe 盖死。实测把 dock 移到左下后，
`copilot-dock.spec.js` 从「6 failed / 1 passed」变成「1 failed / 6 passed」。

为什么不是 A：降为菜单项要改动多个入口且丢位置感；错位是最小改动，两者职责本来就不同。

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
