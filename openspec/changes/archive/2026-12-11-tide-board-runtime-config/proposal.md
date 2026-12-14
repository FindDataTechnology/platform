# Proposal: 生产 TideBoardPage 的「未接入」恒态——前端 VITE env 注入机制整体不存在

## Why（b5 挖掘 + 复核实锤）
`web/src/pages/TideBoardPage.tsx:41`：`const BOARD_URL = String(import.meta.env.VITE_TIDE_BOARD_URL ?? "").trim()`。**Vite 的 `import.meta.env` 是构建时静态替换**——运行时注入无效，且：

1. 全仓 8 个 `VITE_` 变量 **0 个** 在 `fd-infra-deploy` prod yaml 或 `.github/workflows` 被设置过；
2. `Dockerfile` **无 `ARG VITE_*` / build-arg 通路**（实测 `grep -c "ARG VITE_" Dockerfile` = 0）——这个项目的部署链**根本没有「构建时注入前端 env」的机制**；
3. 后果：`TIDE_BOARD_URL` 无默认值 → 生产 `TideBoardPage` **永远显示「未接入」**，board-hardening 4.1「配置后渲染真实数据」在生产不可达（本地能通只因手动 export）。

**这是一批问题不是孤例**：`PackDeployPanel` 的 `VITE_WANXING_CONSOLE_URL` 同病但有默认值兜底（`https://wanxing.finddatatech.cloud`），所以没暴露。

## What Changes
**A（推荐）：运行时配置**——`/api/config` 加 `tideBoardUrl` 字段（服务端从 env `TIDE_BOARD_URL` 读），前端 `TideBoardPage` 从 `useAppConfig()` 取而非 `import.meta.env`。与本项目既有 `useAppConfig`/`app-config-store` 模式一致，无需新构建通路。

顺带把其余 6 个死 `VITE_` 逐个归类：有默认值的保留（如 WANXING_CONSOLE_URL，或也迁到 /api/config 更诚实）、无意义的删。

**B（构建期注入）**：Dockerfile 加 `ARG VITE_TIDE_BOARD_URL` + CI image.yml 传 build-arg——首次引入构建参数通路。**C（服务端代理）** `/api/tide/*` 代理到 facet。

## Impact
- A 是纯增量（config 字段 + 前端读取改一处），无构建链改动。
- 修改后须真验证：生产（或等同部署）`TideBoardPage` 从「未接入」变为渲染真实 board 数据。

## 判据（先在真实部署上 fires）
1. `/api/config` 响应含 `tideBoardUrl`（设了 `TIDE_BOARD_URL` env 时）。
2. 未设 env ⇒ 前端仍「未接入」（诚实降级不变）。
3. 设 env 且可达 ⇒ `TideBoardPage` 渲染真实任务数据（e2e 或真机 ego 验）。
4. `grep -r "import.meta.env.VITE_" web/src` 后死变量清零或都归入「有默认值/已迁移」清单。

## 备注
- b5 挖掘产出，交排期。非急（生产 board 页当前诚实显示未接入，不误导，只是能力没通）。
- 与 board-hardening 4.1 的「配置后渲染」验收直接相关——本 change 是其生产落地的缺失半。
