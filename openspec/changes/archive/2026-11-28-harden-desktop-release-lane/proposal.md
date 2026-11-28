# Proposal

## Why

已安装的用户升不了级。发布道（`latest*.yml` + 安装器）是 tailnet 内的明文地址
（`http://100.64.0.10:9000/yizuo-desktop`），从官网公开下载安装的外网用户查新必然
落在「通道不可达」；同时发布道此刻在广播一个预发布版本（`1.3.29-test`），而官网快照
仍写 `1.3.27`——对账脚本只比「lane vs relay」，两边都坏成一致时会报 OK。再叠加三处
结构性缺陷：macOS 无论是否签名都降级为「仅提示」（`DESKTOP_SIGNED` 全仓无人设置）、
Intel Mac 的更新提示取 `files[0]` 拿到 arm64 包、每次升级全量重下 260–330MB。

## What Changes

- 发布道公开可达：lane 的 `latest*.yml` 与安装器在官网同域提供（HTTPS），tailnet 地址
  降为内部兜底；客户端通道 URL 支持 `https` 与 settings 覆盖（现状保留并写入要求）。
- 发布门：lane 只接受正式版本（拒绝 `-test` 等预发布标记）；tag 发布班的版本必须
  严格高于 lane 当前版本，否则硬失败。预发布产物一律不得进入 lane。
- 对账扩为三向：lane ↔ relay 镜像 ↔ 官网下载快照版本一致；任一侧漂移以非零退出暴露。
- 签名事实随构建走：发布班按密钥是否就绪派生出「本构建已签名」的事实并写进客户端
  可读的位置；未签名构建才降级 notify-only。签名就绪后无需再改代码。
- 按架构选包：更新提示与下载链接按运行架构选 arm64 / x64 产物，Intel Mac 不得被
  引导去下 arm64。
- 差量升级：发布 `.blockmap` 并随 lane 分发，Windows NSIS 走差分下载。
- 清场：切一个正式版本，把 lane 里的 `1.3.29-test` 顶掉。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `desktop-app-update`: 发布道从「私有内网地址」改为「公开可达的 HTTPS 发布道」；
  增加发布门（仅正式版本、严格递增）；对账扩为三向；签名降级改为由构建事实决定；
  更新目标按运行架构选择；升级产物要求可差分。

## Impact

- 代码：`electron/updater-core.js`（通道、架构选包、签名判定）、`electron/updater.js`、
  `scripts/gen-desktop-latest-yml.mjs`（blockmap）、`scripts/desktop-lane-sync.sh`、
  `scripts/desktop-lane-check.sh`（三向对账）、`.github/workflows/release.yml`（发布门、
  签名事实、blockmap）
- 基础设施：`platform.finddatatech.cloud` 的静态下载面（Caddy + `/srv/dl`）新增 lane
  路径与 `latest*.yml`；旧 tailnet lane 保留为内部兜底
- 跨仓：`fd-official-web` 的下载快照（对账第三边）与 `scripts/release-sync.mjs` 的写入
  契约需同步调整
- 用户可见：外网安装的用户首次真正拿到升级；预发布不再流向用户
