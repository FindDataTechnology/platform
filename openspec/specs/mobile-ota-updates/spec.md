# mobile-ota-updates Specification

## Purpose
移动 App 的 **JS 级热更新**：只发 JS bundle 不发新二进制，让只改 JS 的修复在不重装 APK/IPA 的前提下到达已装用户；同时以 runtimeVersion 把「能安全套用此 JS 的二进制」钉死，避免热更新跨越原生依赖边界，并保证 OTA 不可达时 App 仍可用。

## Requirements

### Requirement: 自托管更新协议与清单端点

App SHALL 通过自托管的 Expo Updates 协议读取更新：客户端按 `runtimeVersion` 请求更新清单，服务端返回匹配该 runtime 的最新 bundle 清单与资源地址；MUST NOT 复用任何商店或第三方托管（EAS 等）。更新清单端点 MUST 可被已装客户端在无账号的情况下读取。

#### Scenario: 有更新时下发新 bundle
- **WHEN** 已装客户端以某 runtimeVersion 请求清单且该 runtime 存在更新的 bundle
- **THEN** 服务端下发新 bundle 清单，客户端下载并按协议切到新 bundle

#### Scenario: 已是最新
- **WHEN** 客户端请求清单且当前 bundle 已是该 runtime 的最新
- **THEN** 服务端返回「无更新」结论，客户端继续使用当前 bundle

#### Scenario: 未知 runtime 不崩
- **WHEN** 客户端请求的 runtimeVersion 在服务端无对应 bundle
- **THEN** 服务端以明确错误码回应（非 5xx 崩溃），客户端继续用已装 bundle

### Requirement: runtimeVersion 界定兼容边界

每次发布 SHALL 声明一个 `runtimeVersion`，只有在原生依赖不变的构建之间才能复用同一 runtime；原生依赖（Expo SDK 版本、原生模块集合）变化时 runtime MUST 提升，使旧 runtime 的 bundle 不会被错误套用到新二进制上。

#### Scenario: 同 runtime 可热更
- **WHEN** 一次只改 JS 的发布与已装应用共享同一 runtimeVersion
- **THEN** 新 bundle 可被已装应用接收并在下次启动生效

#### Scenario: 跨 runtime 不下发
- **WHEN** 客户端请求的 runtimeVersion 与某 bundle 的 runtime 不同
- **THEN** 该 bundle 不会被下发给该客户端，客户端不受影响

### Requirement: 二进制通道先于 OTA 且 OTA 失败可回退

OTA SHALL NOT 成为用户获取 App 的唯一路径：公开二进制分发面（正式产物与版本清单）MUST 先可用并稳定，OTA 只在其上叠加 JS 更新。OTA 端点不可达、返回错误或 bundle 校验失败时，App MUST 回退到已安装的 bundle 并正常启动。

#### Scenario: OTA 不可达时回退
- **WHEN** 更新端点不可达或返回错误
- **THEN** App 使用已安装的 bundle 正常启动，不卡启动、不阻塞使用

#### Scenario: OTA 不替代首次安装
- **WHEN** 用户尚未安装 App
- **THEN** 其获取路径仍是公开二进制分发面，而不是 OTA
