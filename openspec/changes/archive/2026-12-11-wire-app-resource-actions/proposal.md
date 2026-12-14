# Proposal: wire-app-resource-actions

## Why

`mobile-app` spec 的资源 requirement 写：资源 tab SHALL 列出资源库，file 行带 **metadata + open action**，`matching mini-program behavior`。对着代码核：

- **App 的 file 资源行点击什么都不做**：`app/src/app/(tabs)/resources.tsx` 的卡片 `onPress={() => (item.type === "chart" ? setPreview(item) : undefined)}`——只有 chart 类型能预览，**file 类型按下无任何反应**，也没有任何行内动作（无预览 / 回到会话 / 重命名 / 删除）。
- **小程序有完整五行动作**：`miniapp/src/pages/resources/index.tsx` 的 `cardActions` 给 file 行渲染「预览（可预览类型）/ 转发 / 回到会话 / 重命名 / 删除」，每个都走既有端点。
- **能力早已在 core 里**：`@platform/core` 的 `resources-api` 导出 `renameResource` / `deleteResource` 等；app 不用它们，等于把已付的共享实现搁置。

结果：app 用户在资源库里看到文件行，点不动、删不掉、改名不了、回不到来源会话——与 spec 承诺的 parity 不符，而 CI 绿（没有一条测试断言这些动作）。

## What Changes

- **File 行接动作**：app 资源 tab 给 file 行提供「打开/回到会话」（`switch_session` 跳回来源）、重命名、删除；可预览类型提供预览（沿用现有 preview sheet 的形态扩到 file 元数据）。
- **复用 core 端点**：用 `renameResource` / `deleteResource`（与小程序/web 同一端点），不新开取数路径。
- **补测试**：动作的纯逻辑（跳转判定 sessionId 存活、删除后列表移除、重命名回写）钉住；负例：动作在某条件下不可用应如实禁用。

## Capabilities

### Modified Capabilities

- `mobile-app`: 资源 tab 的 file 行从「只有 metadata、无动作」变为「带 open/rename/delete 动作，与小程序 parity」。

## Impact

- `app/src/app/(tabs)/resources.tsx`：file 行加动作面（动作条或长按菜单）。
- 复用 `@platform/core` 的 `renameResource`/`deleteResource`/`resources-api` 导出，无新依赖。
- `app/test/`：资源动作测试。
