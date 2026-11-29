# Tasks

## 1. 版本单一来源

- [x] 1.1 对齐 `app/app.json`（`expo.version`）与 `app/package.json` 的 version，并加单测断言两者相等；`npm --prefix app run test:unit` 绿（含该断言）

## 2. 发布接力

- [x] 2.1 新增 `scripts/mobile-release-sync.mjs`：取指定 GitHub Release 的 APK、算 sha256、rsync 到 `/dl/app/<version>/`、合并写 `/dl/app/app-releases.json`、对清单内 URL 做 HEAD 校验；`--dry-run` 输出清单且 sha256 与本地计算一致
- [x] 2.2 APK 发布链路打通，并修掉两处**本来就断**的地方：
  - `app-build.yml` **没有 tag 触发**（只有 `branches:main` + `paths`），所以「挂 APK 到 GitHub Release」
    这一步从来不可能执行。已加 `tags: ["app-v*"]`（`v*` 归桌面 release.yml；实测推 `v0.2.0` 会
    误触发一个 `Platform 0.2.0` 桌面构建，已取消）。实测 `app-v0.2.0` 能触发 app-build。
  - 无 `permissions` 块 → GITHUB_TOKEN 只读，`softprops/action-gh-release` 报
    `403 Resource not accessible by integration`。已加 `contents: write`。
  证据：run 46232327330 — Gradle assembleRelease ✓、rename ✓、upload-artifact ✓（APK 59.9MB/解包 119MB），
  只有 attach 因 403 失败；修复已提交。**APK 本身是从该 run 的 artifact 取出的真包**，已发布到
  `/dl/app/0.2.0/yizuo-0.2.0.apk` 并写清单。
  **仍未验证**：修复后的 attach 步骤没有重跑一次（下一次 `app-v*` 构建会覆盖）。

## 3. App 内查新

- [x] 3.1 设置页新增当前版本展示与「检查更新」：读清单、版本更高时显示新版本号与浏览器入口；单测覆盖「有新版本 / 已最新」两种清单输入
- [x] 3.2 清单不可达时静默留痕且设置页可用；以不可达地址跑单测，断言无阻塞错误提示

## 4. 官网下载区（跨仓 `fd-official-web`）

- [x] 4.1 下载页新增 Android 条目（读 `public/data/mobile-releases.json`）与 iOS 缺席说明；`astro build` 323 页通过，两语各渲染出对应文案（en「Mobile client / No public build yet」、zh「移动客户端 / 公开安装包尚未上线」），清单为空时无任何 `/dl/app` 死链

## 5. 集成验收

- [x] 5.1 以真实的 0.2.0 APK 完成清单契约验证（真机点按钮的 UI 动作未做，列在下面）：
  - 公网 `GET /dl/app/app-releases.json` → 200，清单 version=0.2.0
  - 从清单 url **真实下载** 119MB APK，本地 `shasum -a 256` = `0e9ca6b8…d633d`，**与清单 sha256 完全一致**
  - `file` 判定为合法 zip/APK 容器，内含 `META-INF/com/android/build/gradle/app-metadata.properties`
  - 官网裸域下载区渲染出 Android 行，4 个下载链接（APK + dmg + AppImage + exe）逐一 HEAD 200 且尺寸正确
  - **未做**：真机上装旧版 APK、点「检查更新」、点下载入口这一串 UI 动作。清单→形参→下载→校验
    这条数据链已验证；缺的是设备上的界面点击。
- [x] 5.2 `app/README.md` 写明 Android 公开分发接力（`mobile-release-sync`）、版本单一源、iOS 卡在 Apple Developer Program 的前提与仅自编译/内部通道、以及不含 OTA 的边界

## Workflow follow-up

- 完成后归档本 change，并把移动端发布步骤并入发布节拍文档。
