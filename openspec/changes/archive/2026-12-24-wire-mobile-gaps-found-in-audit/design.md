# Design

## Context

- `app/src/app/(tabs)/_layout.tsx`：5 个 `Tabs.Screen`（index/inbox/cron/resources/zhiyu），无 `tabBarBadge`；未配对重定向到 `/pair`。
- `app/src/app/(tabs)/inbox.tsx`：自身 `fetchInbox()` → `payload.counts.waiting`，但只在屏内。
- `app/src/store/app-store.ts`：存 baseUrl/token/declaredNav，无 inbox count。
- web `Sidebar.tsx`：`/api/inbox?lanes=…` → `counts.waiting`，`setInterval(60s)` + 导航时重拉，`data-testid="nav-inbox-badge"`。
- `@platform/core` 已有 `fetchInbox()`（inbox.tsx 从 core 导入），徽标可复用同一函数。

## Goals / Non-Goals

**Goals:**
- 原生 App 待办 tab 显示「等你 N」徽标，口径与 web 完全一致。
- 补测试钉住派生逻辑（含过期不计、缺席不显示假 0）。
- spec 的 tab 顺序/Purpose 与代码唯一对齐。

**Non-Goals:**
- 不改 tab 的既有首屏（chat 仍是初始 tab）。
- 不新建 inbox 端点（复用 `/api/inbox`）。
- 不改小程序（其 drawer 已有 badge）。

## Decisions

### D1. 徽标读取：复用 core 的 `fetchInbox` + 轻轮询 hook

新增 `useInboxWaiting()`（放 `app/src/lib/` 或 store 旁）：调 `fetchInbox()`，取 `counts.waiting`，60s 轮询 + 进入 inbox 时立即刷新（与 web 同姿态）。缺 404（旧实例）→ 返回 `null`（不是 0），徽标不渲染。

### D2. 派生纯函数 `inboxBadgeLabel`

`inboxWaiting: number | null → string | undefined`：`null`→undefined（无徽标），`0`→undefined（不显示 0，避免「0」噪音——与 web 若显示 0 则对齐，需核对 web 行为），`n>0`→`String(n)`（含上限如 `99+`）。核心断言放纯函数测试里，UI 只接。

### D3. spec 对齐选「改正正文为实际顺序」而非移 tab

spec 正文写「待办/对话/…in that order」与 Purpose「三 Tab」都和实际（对话首、五 Tab、待办第二）不符。改 spec 正文为「对话 / 待办 / 定时任务 / 资源库 / 智语，in that order」，Purpose 的「三 Tab」改「五 Tab」。理由：chat 首屏是既有交付决定，移动它牵动配对后落地与既有 e2e（`pairing.yaml` 断言落在 chat tab）；spec 应对齐实现而非反过来造一个 UI 变更。这是 spec 修正，不是功能变更。

## Risks / Trade-offs

- **轮询成本**：60s 轻轮询与 web 同量级，可接受；离线保留上次数（不闪 0）。
- **口径漂移**：若 core 的 `fetchInbox` 与服务端 `counts.waiting` 定义分叉，徽标会与 inbox 页不一致。缓解：徽标与 inbox 页读同一 `fetchInbox`，单测断言二者同源。
- **spec 改正文**：archive 时 `MODIFIED` 需与主 spec 现有正文逐字对齐再改（否则吞 scenario），按 openspec 纪律整块替换。
