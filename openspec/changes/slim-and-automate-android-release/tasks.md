# Tasks

## 1. ABI 拆分构建

- [x] 1.1 ABI 拆分落地为「每个正式 ABI 跑一次 `./gradlew assembleRelease -PreactNativeArchitectures=<abi>`」（**实现期改判**：原计划的 config-plugin `splits { abi { … } }` 拿不到「只编译两个正式 ABI」——RN 0.86 只在 splits 关闭时才把 `reactNativeArchitectures` 写进 `defaultConfig.ndk.abiFilters`（`NdkConfiguratorUtils.kt`），开 splits 会让四个 ABI 全编译；见 design D1 落地定案）。无 config-plugin、无 `app/android` 生成物改动。
- [x] 1.2 `app-build.yml` 的 `apk` job 改为两次 gradle、各出一包，按 ABI 命名 `yizuo-<ver>-arm64-v8a.apk` / `yizuo-<ver>-armeabi-v7a.apk`；并从包内 `lib/<abi>/` 反查证明没有混入别的 ABI（不靠「但愿参数生效」）。tag 与 `app.json` 版本先比对，不一致在开工前失败。
- [x] 1.3 x86/x86_64 仍只在 `app-e2e.yml`（模拟器）车道；`app-build` 不接受这两个 ABI，`mobile-dl-apply.mjs` 的 `abiOf()` 对测试 ABI 直接拒绝，双重保证不进公开清单。

## 2. 清单与下载页按 ABI

- [x] 2.1 `scripts/mobile-release-sync.mjs`（手工兜底）与 `scripts/mobile-dl-apply.mjs`（自动路径）共用一个 entry 构造器：一个版本一条，`artifacts:[{abi,filename,size,sha256,url}]`，顶层扁平字段指向 arm64 供老客户端读取。
- [x] 2.2 `scripts/test-mobile-release-sync.mjs`：多 ABI 选取、测试 ABI/universal 拒绝、tag 归一化、旧扁平项兼容、`deadLinks` 覆盖 `artifacts[]`（10/10 本地绿）。
- [x] 2.3 `app/src/lib/app-updates.ts`：同时接受旧 `url` 与新 `artifacts[]`，按设备 ABI（`expo-device` 的 `supportedCpuArchitectures`）选包；`app/test/app-updates.test.mjs` 钉住（12/12，本地以 `tsc` 转译该模块后跑 `node --test`）。
- [ ] 2.4 官网下载区按 ABI 展示 —— **手改项**：下载页由独立仓 `fd-official-web` 渲染（参考其 `src/data/desktop-releases.json` 的同类快照），本仓无渲染代码，故不在本仓改。

## 3. 自动同步（tag 驱动）

- [x] 3.1 tag 构建把按 ABI 的 APK 挂到 Release 后，`dl-publish` 档把「两 APK + `entry.json` + `mobile-dl-apply.mjs`」推成 `hkccr/yizuo/android-apk:<ver>`（移动 tag `:apply`）；下载主机 pull 后拷包 → 逐 URL 验 200 → 原子替换清单。凭据边界：不改用公开仓 secret 直连 ssh。**主机侧 timer 为一次性运维，尚未安装**（装好前清单靠手工兜底前进）。
- [x] 3.2 负例已钉住：`scripts/test-mobile-dl-apply.mjs` 断言「URL 校验失败 → 清单字节不变、无 `.tmp` 残留」（8/8 本地绿）。
- [x] 3.3 手工兜底保留且与自动路径同源：`mobile-release-sync.mjs` 直接 import 自动路径的 `buildEntry`/`mergeManifest`，同 sha256、同 URL、同 200 校验（默认只闸本次 entry，`--strict-all` 连历史一起验）。

## 4. 体积验证

- [ ] 4.1 记录拆分前后各 package 实测体积（124.8MB universal `app-v0.2.0` → 各 ABI 实测值）写入维护日志。CI 已把「ABI | bytes | MiB」打进 run summary（`app-build.yml` 的 `Record package sizes` 步），**真实数值待一次 tag 构建**；本机未跑构建，不预填。

## 5. 验证链

- [x] 5.1 `openspec validate slim-and-automate-android-release --strict` —— 通过（`/opt/homebrew/bin/openspec`，2026-12-09 本地实跑："Change 'slim-and-automate-android-release' is valid"）。
- [ ] 5.2 GitHub 公开仓真跑：`app-build` 出两个按 ABI 产物且体积下降、tag 后清单自动前移、下载 URL 200 —— 待真实 tag 构建（`app-v0.3.0`）与主机 timer 就位后核对。
