# Proposal

## Why

移动客户端（`app/`，Expo，iOS/Android 同一代码基）已经能连任意自建实例、有配对与聊天
主链，但它没有可用的分发与更新路径：Android 只在 Actions 里留 artifact（下载需 GitHub
登录），官网没有任何移动端入口，App 内也不知道自己是否过期；iOS 只有 TestFlight/adhoc，
没有 Apple Developer Program 就发不出去。结果是想用移动端的用户拿不到包，拿到包的
用户不知道有新版本。

## What Changes

- Android 公开分发：发布时把签名 APK 发到官网下载域（`/dl/app/<version>/`），并在
  同一处产出移动端版本清单（版本、日期、文件名、sha256、下载地址）。
- 官网下载页增加 Android 条目，读同一份清单（跨仓：`fd-official-web`）。
- App 内查新：设置页展示当前版本，并提供「检查更新」——读版本清单，发现更高版本时
  给出下载入口（交由系统浏览器），失败静默留痕、不弹错、不阻塞使用。
- 版本单一来源：`app.json` 与 `app/package.json` 的版本对齐，由发布流程统一递增。
- iOS：本次**不做**正式分发。先决条件是付费 Apple Developer Program
  （TestFlight/App Store 均需要）；在那之前保持自编译与内部 adhoc。文档写明该前提，
  不做假绿。
- OTA（`expo-updates`）：不在本次范围。它要求先有稳定二进制分发通道，届时单独提案。

## Capabilities

### New Capabilities

- `mobile-distribution`: 移动端产物的公开分发面（Android APK 落点、版本清单契约）与
  客户端内查新行为，含 iOS 未就绪时的诚实缺席。

### Modified Capabilities

- `mobile-app`: 设置面从「显示版本信息」扩展为「显示版本并提供检查更新」。

## Impact

- 代码：`app/src/app/settings.tsx`（版本 + 查新）、`app/src/lib/*`（清单读取）、
  `app/app.json` / `app/package.json`（版本对齐）、
  `.github/workflows/app-build.yml`（发布 APK + 清单）
- 基础设施：官网下载域新增 `/dl/app/<version>/` 与清单文件（复用现有静态下载面）
- 跨仓：`fd-official-web` 下载页新增移动端条目
- 账号依赖：iOS 分发阻塞于 Apple Developer Program；Android 侧载不依赖任何商店账号
