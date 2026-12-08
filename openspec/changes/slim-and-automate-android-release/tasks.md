# Tasks

## 1. ABI 拆分构建

- [ ] 1.1 用 config-plugin（仿 `app/plugins/allow-http.js`）为 prebuild 产物 `build.gradle` 开启 ABI splits（`armeabi-v7a`、`arm64-v8a`），持久化避免 prebuild 重置。
- [ ] 1.2 `app-build.yml` 的 `apk` job 改为产出带 ABI 后缀的多个 APK；`Rename artifact` 按 ABI 命名（`yizuo-<ver>-arm64-v8a.apk` 等）。
- [ ] 1.3 x86_64 仍只在 `app-e2e.yml` 车道产出，确认不进入 app-build 的公开产物。

## 2. 清单与下载页按 ABI

- [ ] 2.1 `scripts/mobile-release-sync.mjs`：`buildReleaseEntry`/`pickApkAsset` 支持一个版本 × 多 ABI（`artifacts:[{abi,filename,size,sha256,url}]`）。
- [ ] 2.2 `scripts/test-mobile-release-sync.test.mjs`：补 ABI 多产物用例 + 旧扁平项兼容用例。
- [ ] 2.3 `app/src/lib/app-updates.ts`：查新同时接受旧 `url` 与新 `artifacts[]`，按设备 ABI 选包；`app/test/app-updates.test.mjs` 钉住。
- [ ] 2.4 官网下载区按 ABI 展示（若官网由本仓渲染则改；否则在 tasks 记手改项与出处）。

## 3. 自动同步（tag 驱动）

- [ ] 3.1 tag 构建把按 ABI APK 附到 Release 后，触发同步作业（镜像轨或受限 deploy key），写前逐 URL 200 校验。
- [ ] 3.2 负例：URL 校验失败时清单不前移（断言或 manual 演练）。
- [ ] 3.3 保留手工 `mobile-release-sync` 作为兜底，确认其结果与自动路径一致（同 sha256/URL）。

## 4. 体积验证

- [ ] 4.1 记录拆分前后各 package 实测体积（124MB universal → 各 ABI 实测值），写入维护日志。

## 5. 验证链

- [ ] 5.1 `openspec validate slim-and-automate-android-release --strict` 通过。
- [ ] 5.2 GitHub 公开仓：`app-build` 出带 ABI 的多产物且体积下降；打一个 tag 后清单自动前移（或演练），下载 URL 200。
