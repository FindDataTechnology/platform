# Tasks

## 1. 版本单一来源

- [x] 1.1 对齐 `app/app.json`（`expo.version`）与 `app/package.json` 的 version，并加单测断言两者相等；`npm --prefix app run test:unit` 绿（含该断言）

## 2. 发布接力

- [x] 2.1 新增 `scripts/mobile-release-sync.mjs`：取指定 GitHub Release 的 APK、算 sha256、rsync 到 `/dl/app/<version>/`、合并写 `/dl/app/app-releases.json`、对清单内 URL 做 HEAD 校验；`--dry-run` 输出清单且 sha256 与本地计算一致
- [ ] 2.2 「tag 构建把 APK 挂到 GitHub Release」**步骤本身早就在文件里，但它从来不可能执行**——
  `app-build.yml` 当时没有 tag 触发（只有 `branches: main` + `paths`）。已修：加 `tags: ["app-v*"]`。
  为什么不是 `v*`：那个命名空间属于桌面 `release.yml`，实测推 `v0.2.0` 触发了一个 `Platform 0.2.0`
  桌面安装包构建（已取消，无产物）。`app-v0.2.0` 实测**能**触发 app-build（`paths`+`tags` 组合不阻断）。
  **未完成**：APK 构建跑到 `Gradle assembleRelease` 后长时间未结束（多次超 25 分钟，历史成功约 20 分钟），
  因此「release 资产存在」这一步仍无证据。本条保持未勾。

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
