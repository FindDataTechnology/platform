# Proposal: meeting-capture-client-wiring

## Why

会议采集（`add-meeting-capture`，已上产 `sha-c9ec23c`）的服务端链路是完整的，但**三端客户端没有一处把它接上**：web `CaptureSession` 与 miniapp/app `CaptureEntry` 创建采集时都只传 `{ title }`，从不声明 `speakerMode:"session"`、从不带 `meetingId`，也没有任何客户端调用「关联采集」路由（`POST /api/zhiyu/meetings/:id/capture`，全仓仅测试脚本引用）。`"shared"` 的语义是房间麦克风**永不归属 owner**（`server/routes/voice.js:605` 注释自陈），于是每台手机录出来的会议都是混录 → 落 `needs_confirmation` → 无人被派发。归档 change 里唯一未勾的验收任务 6.2（两台手机各录一段、各派各的）**今天必然不通过**——这不是「等设备」，是缺客户端接线；两条 e2e 没抓到它，是因为它们直接在 store 里以 `speakerMode:"session"` 造采集，借走了客户端本该提供的身份。

## What Changes

- **web**：`CaptureSession` 增加会议模式（可选 props `meetingId`），创建采集时带 `speakerMode:"session"` 与 `meetingId`；创建成功即调用既有绑定路由；结束后入房一步从会议上下文预填 `roomId`（`zy_` 房号不再要求人工输入）。入口挂在 `MeetingPanel` 的「已加入」状态（录音 UI 仍留在采集车道，不复制进面板——沿用其头注声明的分工）。
- **miniapp**：`capture-upload.ts` 的 create op 契约增加可选 `speakerMode`/`meetingId` 透传（决策仍在 `@platform/core`，运输层只透传）；`CaptureEntry` 接受会议上下文；`zhiyu-api.ts` 增绑定函数；房间页会议卡在已加入态给入口。
- **app**：与 miniapp 同构（复用同一组接口形状与文案）。
- **身份纪律不变**：客户端绝不传任何身份字段；归属 owner 由服务端从认证主体推导（呼应网关侧「不接受客户端自称的身份」与声纹永不参与归属的既定裁决）。
- **散装路径逐字不变**：非会议入口的创建体与行为与今天完全一致（带守卫断言）。
- 服务端与网关**零改动**（路由、字段、校验、归属判定全部已存在并有 e2e）。

## Capabilities

### New Capabilities

（无——所有服务端能力已存在并有规格。）

### Modified Capabilities

- `meeting-capture`: 增加一条要求，钉住「三端客户端把加入的那一路接到采集链路」——加入后从会议入口开始录制、创建即绑定、结束按路入房、散装路径不变。服务端行为零改动，故只 ADDED 一条客户端侧要求，不修改既有七条。

## Impact

- **代码**（全部客户端）：`web/src/lib/capture-api.ts`、`web/src/components/voice/CaptureSession.tsx`、`web/src/components/zhiyu/MeetingPanel.tsx`、`miniapp/src/lib/capture-upload.ts`、`miniapp/src/components/CaptureEntry.tsx`、`miniapp/src/lib/zhiyu-api.ts`、`miniapp/src/pages/zhiyu/room/index.tsx`、`app/src/lib/*`、`app/src/app/(tabs)/zhiyu/[roomId].tsx`。
- **文案**：五个 locale（zh-CN/en/es/fr/ja）的 `zhiyu.meeting.*` 命名空间新增 3-4 个键；`node scripts/check-locales.js` 必须保持 EXIT=0。
- **测试**：新增/扩展 `scripts/test-meeting-capture-*` 与 capture 契约测试；既有 e2e 全绿不回归。
- **无破坏性变更**：服务端 API 形状不变；散装采集路径有守卫证明逐字节不变。
- **解锁**：本变更落地后，归档 change 的 6.2 真机验收才具备通过前提。
