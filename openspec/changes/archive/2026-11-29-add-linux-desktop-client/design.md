# Design

## Context

见 `proposal.md`。现状：`electron-builder.js` 只有 `mac` 与 `win` 段；`scripts/build-node.js`
已支持 linux-x64 的 bundled Node；`afterPack` 的路径分支只区分 darwin 与其它（linux 落到
`resources/app`，正确）；`electron-updater@6.8.11` 自带 `AppImageUpdater`；发布道落地链路
是「CI → hkccr OCI → cheap-3 cron 拉取 → RustFS」，脚本目前硬编码只读 `latest.yml`。

## Goals / Non-Goals

**Goals**
- Linux 用户拿到可安装、可自更新的官方客户端，且与 mac/win 同一发布节奏。
- 常驻能力在 Linux 上的边界不含糊、不假绿。

**Non-Goals**
- 不做 deb/rpm/snap/flatpak，不做 ARM64 产物。
- 不做 systemd 常驻集成（后续独立变更）。
- 不改变 macOS/Windows 的现有行为。

## Decisions

**D1 选 AppImage（x64），不选 deb/rpm。**
AppImage 免 root、单文件、更新用 `rename` 原子替换（失败保留旧版）、自带 blockmap 差分，
跨发行版可用。deb 需要提权、差分依赖仓库、发行版绑定。
代价：依赖 FUSE2 或解包运行——文档给出 `--appimage-extract-and-run` 兜底。

**D2 构建宿主 ubuntu-22.04（glibc 2.35），不在 mac 上交叉出 linux 包。**
保持与 win 相同的「哪平台出哪包」纪律，避免 ABI 与原生插件（better-sqlite3、tree-sitter）
错配。

**D3 更新启用条件是「真以 AppImage 运行」，由 `APPIMAGE` 环境变量判定。**
有 `APPIMAGE` → 走 `AppImageUpdater` 全流程；没有（解包运行、开发态）→ 复用现有通道读法
读 `latest-linux.yml` 并降级为 notify-only，且必须显示「有新版 / 获取路径」，不能说「已下载」。
备选：一律走 autoUpdater——解包运行时会静默失败并报错，用户看到的错误是假的。

**D4 常驻管家在 Linux 上显式 unsupported。**
`installPlan`/`uninstallPlan`/`installed()` 对 linux 返回 `unsupported`，IPC 与设置面渲染
具名原因。备选：注册 systemd user unit 指向 AppImage 挂载路径——挂载点每次启动随机、更新后
失效，是典型的假绿。真正的做法（把 runtime 复制到 `~/.local/share` + systemd unit）另立变更。

**D5 元数据与 lane 分发按平台文件泛化。**
`gen-desktop-latest-yml.mjs` 收集 `.AppImage` 写 `latest-linux.yml`；`desktop-lane-sync.sh`
与 `desktop-lane-check.sh` 从「只读 latest.yml」改为遍历 lane 内所有 `latest*.yml`，
逐文件校验 sha512。备选：为 linux 加一条并行脚本——两份逻辑必然漂移。

**D6 e2e 用解包运行断言通知型状态。**
ubuntu runner 无 FUSE 时用 `--appimage-extract-and-run`；该形态没有 `APPIMAGE`，因此断言
`notify-only` 状态与可下载 URL。真正的「原子替换」留真机验收清单一条。备选：伪造 `APPIMAGE`
env 骗过判定——测的是伪造，不是行为。

## Risks / Trade-offs

- [FUSE2 缺失导致双击打不开] → 文档与下载页给出解包运行命令；后续可考虑首次启动引导。
- [AppImage 体积接近 mac dmg（~330MB）] → 差分更新是主要缓解；体积治理另案。
- [大量发行版组合（UOS/麒麟/Ubuntu）未逐一验证] → 先声明支持 Ubuntu 22.04+ / Debian 12+ 的 x64 桌面，其余「尽力而为」；真机验收记录出具名清单。
- [CI 里 AppImage 与 bundled Node 的原生插件 ABI 需一致] → 构建用与 mocha 相同的 Node 版本（`setup-node` 25 + `build-node.js` 读 `process.version`），沿用 mac/win 的既有保证。
- [Linux 无常驻 → 关窗后定时任务停摆] → 设置面明确写出这一后果，不让用户以为已常驻。

## Migration Plan

1. 先出无签名的 AppImage 并人工在 Ubuntu 22.04 / 24.04 上验证启动、聊天、更新提示。
2. CI 加腿、lane 泛化后再上一次正式发布，官网下载页加 linux 条目（跨仓按发布节奏）。
3. 回滚：Linux 条目从快照中移除即可，不影响 mac/win。
