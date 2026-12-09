# Proposal: slim-and-automate-android-release

## Why

Android 正式产物今天有两处硬伤，且互相加重：

- **超重**：`app-build.yml` 的 `gradlew assembleRelease` 不带 ABI 过滤，出一个 universal APK，实测 **124.8 MB**（全 ABI + JS bundle 全打进单包）。绝大多数用户只需 arm64-v8a，却下载了包含 x86_64 等的整包。
- **发布节奏断裂**：公开清单 `app-releases.json` 仍停在 `0.2.0`（2026-11-29），而 12-04 还有 7 个 app 提交（token 刷新、tab 跟随 pack 声明等）没进任何发布。原因是「tag 构建 → 挂 Release → 运维机手跑 `mobile-release-sync`」这条接力全靠人记得，人一忘，线上就停在旧版本。

（`add-mobile-distribution` 已归档时明确把 ABI 拆分与自动化同步留作后续，本 change 承接这两项，不重复已在册的东西。）

## What Changes

- **ABI 拆分**：`app-build.yml` 改为按 ABI 产出 arm64-v8a、armeabi-v7a 两个正式包；x86_64 只留给 e2e 车道（沿用现有 `-PreactNativeArchitectures=x86_64`），不入公开清单。
- **清单与下载页按 ABI**：`app-releases.json` 每项加 `abi` 字段；下载页/查新按 ABI 区分产物。
- **发布自动化**：版本在 `app/app.json` 提升并推 `app-v<ver>` tag 后，APK 附到 Release 并**自动**触发清单同步（写前逐 URL 200 校验，失败不前移）。
- **同日双保险**：手动 `mobile-release-sync` 仍然可用（保留运维兜底），但它不再是唯一路径。

## Capabilities

### Modified Capabilities

- `mobile-distribution`: 产物体积按 ABI 拆分、清单带 ABI；发布版本推进与清单同步自动衔接（不再依赖手工步骤作为唯一路径）。

## Impact

- `.github/workflows/app-build.yml`：按 ABI 构建、产物命名带 ABI、tag 构建附件带 ABI。
- `scripts/mobile-release-sync.mjs` 与其测试 `scripts/test-mobile-release-sync.mjs`：`abi` 字段、按 ABI 取资产。
- 新增一条自动同步作业（或把现有同步脚本接到 tag 事件上）；下载主机凭据走既有镜像/relay 通道，不进 CI 裸凭据。
- `app/app.json` 若需（ABI 相关 gradle 配置）通过 prebuild 插件或 `app.json` 的 `expo.android`；不新增运行期依赖。
