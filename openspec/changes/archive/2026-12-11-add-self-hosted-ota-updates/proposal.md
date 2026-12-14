# Proposal: add-self-hosted-ota-updates

## Why

移动 App 今天的更新只有一条路：**发新二进制 → 用户手动装新包**。每次只改 JS（文案、布局、非原生逻辑修复）的发布，也要走 APK 重新下载安装；`0.2.0` 之后 12-04 的一批 JS 修复就是这样卡在「线上停在旧包」里（见当前 `app-releases.json` 只有 0.2.0）。

`expo-updates` 只发 JS bundle 就能让这些修复到达已装用户，无需重装。但官方默认托管（EAS）需要账号/外网，而本项目的下载面已自建（`platform.finddatatech.cloud/dl`）。`add-mobile-distribution` 归档时明确把 OTA 列为「另案」。本 change 承接这项：自托管 OTA，复用既有下载域。

## What Changes

- 接入 `expo-updates`：`app/app.json` 配 `updates.url`（指向自托管 manifest 端点）与 `runtimeVersion`（`policy: "appVersion"`，原生依赖变化时随 `app.json` 版本提升）。
- 发布通道：`expo export` 产 bundle + assets，按 `runtimeVersion` 落到 `dl/app/updates/<runtime>/<timestamp>/`。
- 清单/资源端点：实现 expo-updates 协议（`manifest` 与 `assets`），托管在下载域；协议形态沿用官方 `custom-expo-updates-server`（multipart manifest + assets 流），可选 code signing。
- 边界：二进制分发面（`slim-and-automate-android-release` 的 ABI 包 + 清单）必须先可用；OTA 只在其上叠加 JS。

## Capabilities

### New Capabilities

- `mobile-ota-updates`: 移动 App 的 JS 级热更新——自托管 updates 协议、runtimeVersion 兼容边界、二进制先于 OTA 的约束。

## Impact

- `app/app.json`（`updates` / `runtimeVersion`）、`app/package.json`（`expo-updates` 依赖）。
- 新增发布脚本 `scripts/ota-publish.mjs`（`expo export` → 落下载域）与清单/资源端点（静态文件或轻服务）。
- `.github/workflows/`：新增 OTA 发布作业（tag 或手动触发）。
- 复用 `platform.finddatatech.cloud/dl` 下载域与其落点通道（镜像/relay）。
- 依赖：`expo-updates`（与 SDK 57 匹配版本）。
- 外部前提：无（自托管，不需 EAS/账号）；iOS 的 OTA 受签名/Provisioning 约束，本 change 先打通 Android，iOS 列为依赖 Apple 账号的后续。
