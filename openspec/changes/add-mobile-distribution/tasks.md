# Tasks

## 1. 版本单一来源

- [x] 1.1 对齐 `app/app.json`（`expo.version`）与 `app/package.json` 的 version，并加单测断言两者相等；`npm --prefix app run test:unit` 绿（含该断言）

## 2. 发布接力

- [x] 2.1 新增 `scripts/mobile-release-sync.mjs`：取指定 GitHub Release 的 APK、算 sha256、rsync 到 `/dl/app/<version>/`、合并写 `/dl/app/app-releases.json`、对清单内 URL 做 HEAD 校验；`--dry-run` 输出清单且 sha256 与本地计算一致
- [ ] 2.2 `.github/workflows/app-build.yml` 已加「tag 构建把 APK 挂到 GitHub Release」步骤（产物名改带 `app.json` 版本）。
  **未做**：`workflow_dispatch` 实跑确认 release 资产存在——本条依赖一次真实的 tag 发布，留待首个正式移动版本。

## 3. App 内查新

- [x] 3.1 设置页新增当前版本展示与「检查更新」：读清单、版本更高时显示新版本号与浏览器入口；单测覆盖「有新版本 / 已最新」两种清单输入
- [x] 3.2 清单不可达时静默留痕且设置页可用；以不可达地址跑单测，断言无阻塞错误提示

## 4. 官网下载区（跨仓 `fd-official-web`）

- [x] 4.1 下载页新增 Android 条目（读 `public/data/mobile-releases.json`）与 iOS 缺席说明；`astro build` 323 页通过，两语各渲染出对应文案（en「Mobile client / No public build yet」、zh「移动客户端 / 公开安装包尚未上线」），清单为空时无任何 `/dl/app` 死链

## 5. 集成验收

- [ ] 5.1 真机：用旧版本 APK 点「检查更新」→ 显示新版本与下载入口 → 浏览器能取到新 APK，且清单 sha256 与实际下载一致（记录验收结果）
- [x] 5.2 `app/README.md` 写明 Android 公开分发接力（`mobile-release-sync`）、版本单一源、iOS 卡在 Apple Developer Program 的前提与仅自编译/内部通道、以及不含 OTA 的边界

## Workflow follow-up

- 完成后归档本 change，并把移动端发布步骤并入发布节拍文档。
