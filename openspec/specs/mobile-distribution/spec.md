# mobile-distribution Specification

## Purpose
定义壹座移动客户端（Android / iOS）的公开获取与更新方式：可下载的正式产物、客户端可读的
版本清单、应用内查新行为，以及在 iOS 正式分发前提未具备时的诚实缺席。

## Requirements

### Requirement: 移动端产物的公开分发面

Android 正式产物（签名 APK）SHALL 发布到与桌面端同一官网下载域下的版本化路径，并在同一
处维护一份版本清单：版本号、发布日期、文件名、大小、校验和与下载地址。清单 SHALL 可被
客户端与官网在无认证的情况下读取，且 SHALL 只列正式版本。

#### Scenario: 无需任何账号即可取得安装包

- **WHEN** 用户从官网下载页点击 Android 下载
- **THEN** 浏览器直接取得该版本 APK，全程不需要登录任何商店或代码托管账号

#### Scenario: 清单内容足以校验产物

- **WHEN** 客户端或第三方读取版本清单
- **THEN** 它能拿到该版本的文件名、大小、校验和与下载地址，用于校验下载结果

#### Scenario: 预发布不进入公开清单

- **WHEN** 一次构建的版本被标记为预发布
- **THEN** 它不出现在公开版本清单中，用户端读到的仍是当前正式版本

### Requirement: 应用内查新

App SHALL 在设置面展示当前版本，并提供「检查更新」：读取版本清单，若清单版本更高，SHALL
展示新版本号与下载入口（交由系统浏览器打开）；失败 SHALL 静默留痕且不阻塞使用。查新 MUST
NOT 依赖任何应用商店，也 MUST NOT 自行安装 APK。

#### Scenario: 发现新版本的入口

- **WHEN** 用户点击检查更新且清单版本高于当前版本
- **THEN** 界面显示新版本号与下载入口，点击后由系统浏览器打开下载地址

#### Scenario: 已是最新

- **WHEN** 用户点击检查更新且清单版本不高于当前版本
- **THEN** 界面显示已是最新，不出现错误提示

#### Scenario: 清单不可达时静默

- **WHEN** 查新请求失败（网络/清单不可读）
- **THEN** 应用照常可用，仅在本地留痕，不弹错误、不重试风暴

### Requirement: iOS 正式分发未就绪时如实说明

在 Apple 开发者账号前提未具备时，iOS SHALL NOT 提供公开下载入口；官网与应用内文档 SHALL
如实说明 iOS 当前仅支持自编译或内部测试通道，MUST NOT 呈现为可公开下载。

#### Scenario: 官网不出现失效的 iOS 下载

- **WHEN** 访客查看移动端下载区且 iOS 尚无公开分发
- **THEN** 页面说明 iOS 暂不提供公开下载及原因，且不渲染任何指向不存在产物的链接

### Requirement: 正式产物体积按 ABI 拆分

Android 正式产物 SHALL 按目标 ABI 拆分（至少 arm64-v8a 与 armeabi-v7a 各自成包），MUST NOT 默认只提供包含全部 ABI 的 universal 单包作为公开下载；面向端到端测试的 x86_64 包属于测试车道产物，MUST NOT 进入公开分发清单。版本清单 SHALL 指明每个产物适用的 ABI。

#### Scenario: 下载页按 ABI 提供产物
- **WHEN** 用户从官网下载页取 Android 安装包
- **THEN** 页面提供按 ABI 区分的产物（arm64-v8a / armeabi-v7a），清单标明每个产物的 ABI 与校验和

#### Scenario: 测试 ABI 不进公开清单
- **WHEN** 一次构建产出 x86_64 测试包
- **THEN** 该包不出现在公开版本清单中，仅供端到端车道使用

#### Scenario: 单 ABI 包明显小于 universal
- **WHEN** 同一版本同时存在按 ABI 拆分包与历史上的 universal 包
- **THEN** 每个单 ABI 包的体积显著小于 universal 包，且将其安装到对应 ABI 的设备可正常启动

### Requirement: 版本推进与分发清单自动衔接

当 App 的发布版本号被提升并推上发布 tag 时，公开版本清单 SHALL 被自动更新到该版本；清单的下载地址 SHALL 在写入前完成可达性校验。该自动路径 MUST NOT 依赖「发布后由人手工同步」作为唯一方式（手工同步可保留为兜底，但不是唯一通道），且清单 SHALL 只列正式版本。

#### Scenario: 打 tag 后清单自动前移
- **WHEN** 维护者提升 `app/app.json` 的发布版本并推送对应发布 tag
- **THEN** 公开版本清单在该 tag 构建产物就绪后自动更新到新版本，且新版本下载地址在写入前已校验可达

#### Scenario: 同步失败不发布半成品
- **WHEN** 清单写入前的可达性校验失败
- **THEN** 清单保持为上一正式版本，不写入指向不可达产物的条目

#### Scenario: 手工兜底仍可用
- **WHEN** 自动同步通道不可用，维护者手动运行同步脚本
- **THEN** 清单被正确前移，结果与自动路径一致（同 sha256、同 URL 校验）
