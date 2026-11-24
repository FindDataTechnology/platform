## Why

`voice-lane` 已经把「一段音频 → 一段文字 → 插入输入框」跑通了，但那条要求是**按浏览器写的**：
「the composer SHALL offer a microphone control that records with `MediaRecorder`」。
小程序与移动端根本没有 `MediaRecorder`——它们的录音器是 `RecorderManager` 与原生录音 API。

后果是同一个产品能力在三端不一致：web 能说，小程序和 App 上的人**只能打字**。而这两个端恰恰是
「在路上、在会议室外、手不方便」时最需要说话的端。

这一件只补最短的一环：**三端都能按住说话，转写结果填进输入框，不自动发送**。长音频采集、
说话人归属与按人路由是后续 change，不在此列。

## What Changes

- `voice-lane` 的「Composer 语音输入走专用路径」由**绑定 `MediaRecorder`** 改为**绑定客户端录音器**：
  web 仍是 `MediaRecorder`（行为逐字节不变），小程序用 `RecorderManager`，移动端用原生录音。
- 新增移动端专属行为要求：录音授权与其被拒后的路径、取消录音零副作用、**客户端先判时长与格式**
  （在本地就拒掉必然失败的请求）、转写中切后台/离开页面的恢复语义。
- 新增跨端一致的**交互状态机**（idle / requesting / recording / cancelling / transcribing / error），
  由三端共用一份实现 + 每端一个录音适配器，避免三个端各自写一套状态。
- 移动端音频 SHALL 走 `/api/voice/transcriptions` 专用通路，**不得**走文档附件通路（web 已有此纪律，
  移动端此前无此通路，一并钉死）。
- **不改**：`voice-lane` 的服务端转发契约、凭据解析顺序、25MB 上限、配置块与状态读；
  web 的录音/朗读行为；既有的文档附件通路与文件库。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `voice-lane`: 「Composer 语音输入走专用路径」由绑定浏览器 `MediaRecorder` 改为绑定客户端录音器
  （web 保持 `MediaRecorder` 且行为不变），并新增移动端录音授权、取消零副作用、客户端预判时长与格式、
  切后台恢复四项行为。

## Impact

- **web**：零改动（`web/src/lib/voice.ts` 与 composer 保持原样；本 change 只要求其行为不被破坏，
  并由回归用例钉住）。
- **miniapp**：新增 `miniapp/src/lib/recorder.ts`（`Taro.getRecorderManager` 适配器：授权、格式、时长上限、
  取消、`uploadFile` 上传）；`pages/chat/index` 的输入区接入按住说话控件。
- **app（Expo）**：新增 `app/src/lib/recorder.ts`（`expo-audio` 适配器）；`app/package.json` 增加
  `expo-audio` 依赖；`(tabs)/index.tsx` 的 composer 接入同一控件。
- **packages/core**：新增与平台无关的录音状态机 `voice-recorder.ts`（`idle → requesting → recording →
  transcribing → idle｜error`，含 cancel 与超时），三端共用；`packages/core` 不新增任何运行时依赖。
- **server**：零改动（复用 `/api/voice/transcriptions` 与 `/api/voice/status`）。
- **测试**：新增 `packages/core` 的状态机单测（全迁移矩阵 + 取消 + 超时）；小程序端新增一套可离线跑
  的适配器契约测试（录音器以桩替身注入）；App 端同构。真机走查单独一条，不并入 CI。
- **兼容性**：无新 env、无服务端契约变更；未配置语音时三端都不渲染入口（沿用既有 `voice.status` 判定）。
