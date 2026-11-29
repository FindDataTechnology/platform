# Proposal

## Why

壹座桌面端只发 macOS 与 Windows。Linux 用户（含国产化办公环境）没有可安装、可升级的
官方客户端，只能拿源码自跑。底座其实已经具备一半：`scripts/build-node.js` 已产出
linux-x64 的 bundled Node，`afterPack`、supervisor 与主进程没有 macOS/Windows 专属
依赖，应用图标为 1024×1024。缺的是打包目标、发布道参与、更新生命周期接入，以及
「常驻管家在 Linux 上做不到」这件事的诚实表达。

## What Changes

- 新增 Linux 打包目标：**AppImage x64**（免 root、原子替换、内置 blockmap 差量），
  产物名含版本与架构。
- 发布道参与：生成 `latest-linux.yml`，与 `.exe`/`.dmg` 同批进入发布 lane；分发与
  对账脚本从「只认 `latest.yml`」改为遍历所有平台元数据。
- 更新生命周期：Linux 上启用 electron-updater 的 AppImage 更新路径；在非 AppImage
  运行环境（解包运行、开发态）如实降级为「仅提示」，不伪造自动安装。
- CI：新增 ubuntu-22.04 x64 构建腿（glibc 基线取 22.04，兼容较老发行版），产物随
  发布班上传；更新 e2e 增加 Linux 腿。
- 常驻管家（steward）在 Linux 上**明确不支持**：设置面显示具名原因，绝不注册指向
  AppImage 临时挂载路径的假单元。systemd 集成与稳定运行目录是后续独立变更。
- 下载页数据契约加入 `linux`（跨仓：`fd-official-web` 的平台白名单与快照校验）。

## Capabilities

### New Capabilities

- `linux-desktop-client`: Linux 发行形态（AppImage x64）、安装与运行的最小前提、参与
  既有升级生命周期的方式，以及常驻能力在 Linux 上的明确边界。

### Modified Capabilities

无。常驻能力的 Linux 边界以新增要求落在 `desktop-supervisor`（加法，不改写既有要求）。

## Impact

- 代码：`electron-builder.js`（linux 段）、`electron/updater-core.js`
  （`autoUpdateSupported`）、`scripts/gen-desktop-latest-yml.mjs`、
  `scripts/desktop-lane-sync.sh`、`scripts/desktop-lane-check.sh`、
  `.github/workflows/release.yml`、`.github/workflows/desktop-update-e2e.yml`、
  `electron/steward-install.js` 与 `electron/steward-ipc.js`（Linux 明确 unsupported）
- 依赖：无新增；复用 `electron-builder@26` / `electron-updater@6.8` 的 Linux 支持
- 跨仓：`fd-official-web` 下载页平台白名单与校验、`scripts/release-sync.mjs`
- 文档：Linux 安装说明（FUSE2 缺失时 `--appimage-extract-and-run` 兜底）
