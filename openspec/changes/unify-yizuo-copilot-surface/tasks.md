# 任务

## 1. 判定函数与单测

- [x] 1.1 新增 `web/src/lib/copilotSurfaces.ts`：导出
      `shouldMountWanxingCopilot(pathname, search): boolean`，退场规则见 design D2。
      验证：新增 `web/src/lib/copilotSurfaces.test.ts`，枚举 `/chat`、
      `/chat/abc`、`/zhiyu`、`/zhiyu/r1`、`/boards/facet`、`/fleets`、
      `/fleets/x`、`/packs`、`/agents?tab=market`、`/agents?tab=skills`、
      `/agents`、`/knowledge`、`/settings/general`、`/login` 的期望布尔值，
      `npx vitest run web/src/lib/copilotSurfaces.test.ts` 全绿。
- [x] 1.2 断言口径与 `CopilotDockTrigger` 挂载点同源：在 `CopilotDock.tsx` 的
      `lineForLocation` 旁加一行注释指向新模块，并让上述用例覆盖它当前能解析出线的
      全部路由。验证：用例集合与 `grep -rn "CopilotDockTrigger" web/src` 的命中页一致。

## 2. 萬星副驾按路由退场

- [x] 2.1 `WanxingCopilotHost.tsx`：按 `pathname + search` 求值，对
      `iframe[data-wanxing-copilot]` 设 `style.display = "" | "none"`；同时建
      `MutationObserver`（`document.body` / `childList`）对晚挂载的 iframe 应用同一规则；
      卸载时 `disconnect()` 并复位 `display`。验证：本地 `npm run web:dev` +
      后端 `npm start`，在 `/chat`、`/boards/facet`、`/knowledge` 三处用元素面板确认
      iframe 的 `display` 值分别是 `none`/`none`/空，且被隐藏时那一角可以点到宿主页面。
- [x] 2.2 复核收起态不拦截点击：在 `/chat` 页把窗口缩到最小后点击右下角原 iframe 区域，
      确认点到的是宿主元素而不是空 iframe。验证：目检 + 元素面板 `document.elementFromPoint`
      返回值截图。

## 3. CopilotDock 缩放

- [x] 3.1 `CopilotDock.tsx`：面板容器改 `resize: both; overflow: hidden`，尺寸上限
      `max-width: 92vw`、`max-height: 92dvh`；表头新增「放大 / 还原」按钮，放大态为
      `min(720px, 92vw) × 92dvh`；尺寸写
      `localStorage["platform.copilotDock.size"]`，打开时读取。验证：手动在看板页
      打开 dock，拖拽右下角把手改变尺寸、点放大/还原、关闭后重开——尺寸沿用且 iframe
      内会话未重建（上下文条仍显示原 board line）。
- [x] 3.2 文案进五个 locale（zh-CN / en / ja / fr / es）：`copilot.maximize`、
      `copilot.restore`。验证：`grep -c "copilot.maximize" web/src/locales/*/common.json`
      五份均为 1，且 `npm run web:build` 无缺失键。

## 4. 端到端实证

- [x] 4.1 真机三条：`/chat` 无萬星圆钮；`/boards/facet` 只有 dock 入口；`/knowledge`
      有萬星圆钮且可展开对话。验证：三条各留截图到 change 目录 `evidence/`。
- [ ] 4.2 出片并在生产域名复验同样三条（`platform.finddatatech.cloud`）。验证：
      生产截图与本地一致。

## 5. 规格

- [ ] 5.1 `openspec validate unify-yizuo-copilot-surface --strict` 通过；
      `openspec sync --change unify-yizuo-copilot-surface` 把三个改写后的要求并入
      `openspec/specs/web-chat-ui/spec.md`。
