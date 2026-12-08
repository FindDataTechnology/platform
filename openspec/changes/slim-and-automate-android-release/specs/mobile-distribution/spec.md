# Spec Delta

## ADDED Requirements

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
