# Design

## Context

- App 是 Expo SDK 57 / RN 0.86，`app/app.json` 有 `newArchEnabled: true`、`scheme: yizuo`，无 `updates` 字段、无 `expo-updates` 依赖。
- 下载域：`platform.finddatatech.cloud/dl/app/<ver>/` 已有 APK 与 `app-releases.json`；桌面产物经 `hkccr` 镜像轨落 cheap3 `/srv/dl/`（CI→cheap3 直连不可达实锤）。
- 官方自托管样例 `expo/custom-expo-updates-server`：Next.js 端点 `GET /api/manifest`（multipart，按 `expo-platform`/`expo-runtime-version` 选最新目录）+ `GET /api/assets`（流字节）；update 由 `npx expo export` 产 `dist/` 落到 `updates/<runtime>/<ts>/`。
- OTA 是「协议 + 端点 + 目录布局」三件事，无 SDK 版本硬依赖；客户端 `updates.url` 指向端点即可，`runtimeVersion.policy=appVersion` 为默认。

## Goals / Non-Goals

**Goals:**
- 只改 JS 的发布能到已装用户，无需重装。
- runtimeVersion 把兼容边界钉死（appVersion 策略）。
- 失败可回退，OTA 不替代二进制分发。

**Non-Goals:**
- 不做 EAS / 第三方托管。
- 本 change 不打通 iOS OTA（受签名/Provisioning 约束，依赖 Apple 账号，后续）。
- 不做静默后台安装绕过系统（OTA 仅切 JS bundle，操作系统仍控制二进制）。
- 不引入 code signing 作为首版必需项（可选、后加；无签名的自托管对内部/测试分发足够，公开分发再评估）。

## Decisions

### D1. runtimeVersion 用 appVersion 策略

`app/app.json` 加 `"runtimeVersion": { "policy": "appVersion" }`。原生依赖变化时随 `expo.version` 提升 → runtime 自动前移，旧 bundle 不会错套新二进制。选 appVersion 而非 fingerprint：fingerprint 每次原生指纹变动都需重出二进制，对「测试环境、频繁小步」过重；appVersion 足够守边界，且与「版本单一源 = app.json」既有决定一致。

### D2. 端点复用下载域，静态优先

首版把 OTA 端点做成**静态可服务**形态：`expo export` 的 bundle/assets 落 `dl/app/updates/<runtime>/<ts>/`，manifest 由一个小端点按请求头选最新目录并拼 multipart。可选两种实现：
- (a) 纯静态 + 预生成：发布时把 manifest 预生成为文件，端点仅做「按 runtime/platform 选目录」的重定向/映射（需服务端有该逻辑）；
- (b) 轻 Node 端点：把 `custom-expo-updates-server` 的 `manifest`/`assets` 逻辑裁剪成无框依赖的 handler，挂在现有 edge/Caddy 后或独立小服务。

首选 (b) 的裁剪版——因为 multipart manifest 与直接选目录逻辑不适合纯静态；但保持它无状态、读目录、零外部依赖。落点仍走既有镜像/relay 通道（不在 CI 裸放主机凭据）。

### D3. 发布触发：JS-only 变更时手动/tag，不每 push

OTA 发布是「内容上线」动作，与二进制发布解耦：只改 JS 的提交累积到一次 OTA 发布（手动 dispatch 或独立 OTA tag），复用 `expo export`。不每 push 自动发（避免半成品 JS 上线）。

### D4. 失败回退是协议自带行为，需显式验证

expo-updates 在端点不可达/校验失败时默认回退到 embedded bundle。首版要在真机/模拟器断言：断网启动 → 用已装 bundle 正常起；坏 manifest → 不卡启动。

## Risks / Trade-offs

- **新架构 + expo-updates 兼容**：RN 0.86 / 新架构下 `expo-updates` 版本需与 SDK 57 对齐；若不稳，退到「仅测试分发」并用 EAS-free 的裸 export 验证。缓解：先在 Android 模拟器打通，记版本矩阵。
- **无 code signing 的安全面**：自托管 + 无签名意味着能改端点的人能下发任意 JS。测试环境可接受；公开分发前必须加 code signing（`updates.codeSigningCertificate`）。在 design 明确标注为公开前的门。
- **落点凭据边界**：同 `slim-and-automate-android-release`，走镜像/relay，不裸放主机 SSH。
- **iOS OTA 缺口**：本 change 不覆盖，README/文档如实标注「Android OTA 已通，iOS 待 Apple 账号」。
