# Tasks

## 1. 打包目标

- [x] 1.1 `electron-builder.js` 增加 `linux` 段（AppImage x64、桌面分类、产物名含版本与架构）；CI 上 `npm run dist -- --linux --x64` 产出 `Platform-<version>-x64.AppImage`
- [x] 1.2 AppImage 在 ubuntu-22.04 runner 上真构建并启动：解包后 `squashfs-root/resources/app` 存在、
  `electron-updater` 可解析、主进程走到 `[electron] main loaded, packaged= true` 并完成一次查新
  （run 46133330785，Linux 腿 success）。桌面入口/图标由 electron-builder 的 linux.desktop 配置产出。

## 2. 更新生命周期接入

- [x] 2.1 `electron/updater-core.js`：Linux 且存在 `APPIMAGE` 时启用自动更新（并入 `autoUpdateSupported`）；`node --test scripts/test-desktop-update.mjs` 覆盖启用/禁用两态
- [x] 2.2 无 `APPIMAGE` 时读 `latest-linux.yml` 并降级 notify-only（不得报「已下载」）；单测用假 fetch 断言状态与消息

## 3. 发布道与 CI

- [x] 3.1 `scripts/gen-desktop-latest-yml.mjs` 收集 `.AppImage` 生成 `latest-linux.yml`；对样例 dist 运行断言文件生成且版本正确
- [x] 3.2 `scripts/desktop-lane-sync.sh` 与 `desktop-lane-check.sh` 泛化为遍历 lane 内所有 `latest*.yml`；用「只有一个平台 yml」与「三平台齐全」两份假目录各跑一次并断言结果
- [ ] 3.3 `release.yml` 已加 ubuntu-22.04 x64 构建腿（含 Linux 打包依赖）、产物上传含 `*.AppImage`、release job 拉取该 artifact。
  **未做**：整条 `release.yml` dispatch 实跑——它同时构建 mac/win 并创建 GitHub Release（约 30 分钟且有外部影响），
  留待首个带 Linux 的正式 tag。Linux 产物本身已由 `desktop-update-e2e` 的 ubuntu 腿真构建并验活。
- [x] 3.4 `desktop-update-e2e.yml` 的 Linux 腿实跑通过（run 46133330785）：Phase 1 断言 `up-to-date`、
  Phase 2 断言 `notify-only` 且下载 URL 可达。落地中发现并修掉三件只有真跑才暴露的事：
  ① runner 无显示 → 加 xvfb + Electron 运行库；② 二次 `--appimage-extract-and-run` 会重新解包并崩溃
  → 改用已解包的 `squashfs-root/AppRun`；③ 阶段间按产物名 pkill 杀不到实际进程、旧实例持有
  singleton lock → 改为按真实启动目标清理。

## 4. 常驻能力边界

- [x] 4.1 `electron/steward-install.js` 与 `electron/steward-ipc.js` 对 Linux 返回 `unsupported` 并在 IPC 结果中带具名原因；单测断言 `registrationArtifacts` 与安装/卸载计划均为 unsupported
- [x] 4.2 设置面常驻面板在 Linux 渲染「本平台暂不支持常驻」及原因，不渲染成功态；以 Linux 真机或注入 platform 的单测断言文案与按钮状态

## 5. 跨仓与文档

- [x] 5.1 `fd-official-web` 平台白名单加入 `linux`（`src/lib/desktop-releases.ts`）+ 两语 `download.platform.linux` 标签；
  `desktop-releases.json` 校验器用打包后的真实加载器实测通过（11 条快照仍合法）。
  **未做**：快照里还没有 Linux 条目——产物尚未构建，写进去只能填一个不可用的链接（校验器会拒收），
  待首个带 AppImage 的正式版本发布后由 `release-sync` 写入。
- [x] 5.2 新增 `docs/LINUX-DESKTOP.md`（安装/更新/FUSE2 兜底/常驻边界/支持范围/卸载）。
  **未做**：真机照文档走通——本机无 Linux 环境，待首次 AppImage 构建后补验。

## Workflow follow-up

- 完成后归档本 change 并在 `desktop-app-update` / 下载页文档中互相引用。
