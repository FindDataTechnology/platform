# Tasks

## 1. 客户端接入

- [ ] 1.1 `app/app.json`：加 `"runtimeVersion": { "policy": "appVersion" }` 与 `updates.url`（指向自托管 manifest 端点）；`updates.enabled: true`、`fallbackToCacheTimeout`。
- [ ] 1.2 `app/package.json`：加与 SDK 57 匹配的 `expo-updates` 依赖；`npx expo install expo-updates` 对齐版本。
- [ ] 1.3 prebuild 后确认 `AndroidManifest.xml` 有 `EXPO_RUNTIME_VERSION` / `EXPO_UPDATE_URL` meta-data。
- [ ] 1.4 `app/test/app-updates.test.mjs` 增：查新（既有）与 OTA runtimeVersion 读取不冲突；version:sync 仍绿。

## 2. 端点与发布

- [ ] 2.1 发布脚本 `scripts/ota-publish.mjs`：`npx expo export` → 落 `dl/app/updates/<runtime>/<ts>/`；走镜像/relay 通道到下载域。
- [ ] 2.2 端点：裁剪 `manifest` + `assets` 逻辑为无框依赖 handler（multipart manifest 按 `expo-platform`/`expo-runtime-version` 选最新目录；assets 流字节）。挂在下载域。
- [ ] 2.3 负例：未知 runtime → 明确 404 而非 5xx；坏 manifest → 客户端回退。

## 3. runtime 边界验证

- [ ] 3.1 同 runtime 只改 JS：发一次 OTA，模拟器/真机下次启动生效。
- [ ] 3.2 跨 runtime：请求与 bundle runtime 不同时不下发，客户端不受影响。
- [ ] 3.3 原生依赖变更时 `expo.version` 提升 → runtime 前移，旧 bundle 不再下发（断言 runtime 目录隔离）。

## 4. 失败回退

- [ ] 4.1 断网启动：用已装 bundle 正常起，不卡。
- [ ] 4.2 端点坏/不可达：不阻塞使用，本地留痕。

## 5. 边界与后续

- [ ] 5.1 `app/README.md` / 文档：标注「Android OTA 自托管已通；iOS OTA 待 Apple 账号」「公开分发前需加 code signing」。
- [ ] 5.2 `openspec validate add-self-hosted-ota-updates --strict` 通过。

## 6. 验证链

- [ ] 6.1 以 GitHub 公开仓 CI 结论为判据：新建的 OTA 发布作业成功产出 bundle；模拟器/真机回退与生效两态都验到。
