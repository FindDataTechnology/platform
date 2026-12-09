# 壹座 · Yizuo — Universal Client (Android / iOS)

壹座官方通用客户端：连接任意自建壹座实例。首次使用在网页端 **设置 → 已配对设备** 生成绑定码，App 扫码（或输入地址 + 6 位码）完成设备配对。

## 开发

```bash
npm install
npm run start        # Expo dev server（真机用 Expo Go / 开发构建）
npm run typecheck    # tsc
npm run test:unit    # 单测 + 真实例集成冒烟 + i18n CJK 门
```

`@platform/core` 通过 `file:../packages/core` 引用（与 web/miniapp 同模式），仓库根目录下开发。

## 自编译（开源自足路径）

无需 EAS：本地出原生工程并构建。

```bash
npm install
npx expo prebuild --platform android   # 生成 app/android/
cd android && ./gradlew assembleDebug  # → app/build/outputs/apk/debug/
npx expo prebuild --platform ios       # 需 macOS + Xcode；生成 app/ios/
# iOS: cd ios && pod install && xcodebuild …（或 xed ios 打开工程）
```

包标识 `com.finddata.platform`（iOS bundle 同名）；签名用自己的开发者证书即可。

## 官方构建（维护者）

EAS Build（`eas.json` 的 `release` profile）：`eas build --profile release --platform all`；Android 产物为 signed APK 挂 GitHub Releases，iOS 走 `eas submit` 上 TestFlight。

### Android 公开分发（不需要任何商店账号）

tag 构建（`.github/workflows/app-build.yml`）把 APK 挂到 GitHub Release；运维机随后跑

```bash
DL_HOST=cheap3 node scripts/mobile-release-sync.mjs v<版本>
```

它取 APK、算 sha256、rsync 到 `https://platform.finddatatech.cloud/dl/app/<版本>/`，并合并写
`/dl/app/app-releases.json`（**App 内「检查更新」唯一读取的文件**），最后逐个 URL 做 200 校验。

版本号只有一个源：`app/app.json` 的 `expo.version`。改版本后跑 `npm run version:sync`，
`test/version-sync.test.mjs` 会拦住漏改。

### iOS 为什么还没有公开下载

TestFlight 与 App Store 都需要付费的 **Apple Developer Program**（$99/年）。账号未就位前，
iOS 只有两条路：自编译（见上文）或内部 adhoc 分发。官网下载区据此只显示 Android，
并写明原因——不做指向不存在产物的假链接。

### 更新：二进制 + 自托管 OTA

两条路径都读同一个版本源（`app/app.json` 的 `expo.version`）：

1. **二进制（APK）**：App 内「设置 → 检查更新」读 `/dl/app/app-releases.json`，有新版本时
   给出下载入口（交系统浏览器），**不自行安装、不依赖商店**。
2. **JS bundle（OTA，Android 已通）**：`expo-updates` 自托管在同一个下载域，只发 JS，
   装了这个原生模块的 release 包下次启动生效、无需重装。**本 change 之前构建的包（含线上
   0.2.0）没有该模块，收不到 OTA——必须先发一个新二进制（首发把 `expo.version` 提到
   0.2.1，OTA 就发到 `updates/0.2.1/`）。**

OTA 配置在 `app/app.json`：`updates.url` =
`https://platform.finddatatech.cloud/dl/app/updates/manifest`，
`runtimeVersion.policy = "appVersion"` → runtime 就是 `expo.version`；**原生依赖变化必须提升
版本号**，旧 bundle 才不会套到新二进制。`fallbackToCacheTimeout: 5000` 保证端点不可达时
启动最多等 5 秒，随后用包内 bundle。

发布（运维机直发，或 `.github/workflows/app-ota.yml` 手动/tag）：

```bash
node scripts/ota-publish.mjs --platform android --out dist/ota
DL_HOST=cheap3 node scripts/ota-publish.mjs --platform android --rsync
```

端点与目录布局、验证/回退、Caddy 转发见 [`docs/mobile-ota.md`](../docs/mobile-ota.md)。

**公开分发前必须加 code signing**（`updates.codeSigningCertificate` + 服务端签名器）；
当前未签名的自托管仅适合内部/测试分发。**iOS OTA 待 Apple Developer Program 账号**，本版
只打通 Android。

## Maestro e2e

`.maestro/` 四条流（配对/聊天/Tab/语言切换），CI 见 `.github/workflows/app-e2e.yml`；本地 `maestro test .maestro/tabs.yaml`。

## 范围（v1）

对齐小程序主链（聊天/定时/资源/分享）+ 设置页；不做离线推送、深链、双主题（见 openspec
`add-mobile-app`）。OTA 已由 `add-self-hosted-ota-updates` 接入（Android）。
