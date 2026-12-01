# linux-desktop-client Specification

## Purpose
定义壹座桌面客户端在 Linux 上的发行形态与运行前提：单一可安装产物、免 root、可参与既有
升级生命周期，并对能做到与做不到的能力（尤其是常驻管家）保持诚实。

## Requirements

### Requirement: Linux 发行形态

Linux 客户端 SHALL 以单文件 AppImage（x64）发行，产物名 SHALL 含版本与架构。安装 SHALL
NOT 需要 root 或包管理器。应用 SHALL 提供桌面入口（菜单项与图标），并 SHALL 能与 macOS /
Windows 构建同批发布、同一发布道分发。

#### Scenario: 免 root 安装即用

- **WHEN** 用户在任意支持 x64 的桌面发行版上取得 AppImage 并赋予可执行权限
- **THEN** 应用可双击启动并进入正常工作界面，全程未请求提权

#### Scenario: 与其它平台同批发布

- **WHEN** 一次正式版本发布完成
- **THEN** 发布道同时提供该版本的 Linux 元数据与产物，且版本号与 macOS/Windows 一致

#### Scenario: 缺少运行依赖时给出可操作说明

- **WHEN** 目标机缺少 AppImage 运行所需的 FUSE 支持
- **THEN** 用户可依据随产物给出的说明以解包方式运行，而不是只看到无法打开的静默失败

### Requirement: Linux 参与升级生命周期

Linux 客户端 SHALL 参与 `desktop-app-update` 定义的查新、后台下载、退出时安装与哈希校验
生命周期；更新 SHALL 以原子方式替换当前 AppImage，替换失败时 MUST 保留可用的旧版本。当
应用并非以 AppImage 形态运行（解包运行、开发态）时，客户端 SHALL 降级为「有新版仅提示并
给出获取路径」，MUST NOT 声称已完成自动安装。

#### Scenario: AppImage 形态自动升级

- **WHEN** 以 AppImage 运行的客户端发现更高正式版本
- **THEN** 它后台下载并校验哈希，在用户退出时原子替换自身，失败则旧版本继续可用

#### Scenario: 解包运行时不谎报自动安装

- **WHEN** 应用以解包方式运行（无 AppImage 运行环境）且发现新版本
- **THEN** 界面显示新版本与获取路径，不显示「已下载/退出时安装」这类未发生的事实
