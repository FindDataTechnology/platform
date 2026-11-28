# dsh-version-matrix Delta

## MODIFIED Requirements

### Requirement: 启动期安装树一致性硬门
从矩阵构建的部署启动时（paas server 与 agent-runner），系统 SHALL 校验实际安装树与冻结 lock 的一致性；偏差 SHALL 按性质分级：**剪枝名单内**的缺席放行并标注剪枝标记；**lock 中标记为 optional 的条目**缺席放行并标注 optional 标记（npm 本就不保证安装全部 optional 依赖，其缺席按定义可生存，而真被运行时 import 的包仍会在启动/会话期显形）；其余任何偏差（名单外缺失、多出、版本不一致）SHALL 拒绝启动并输出包级 diff 报告。一个名字只要存在任一条非 optional 的 lock 条目，就 SHALL 按非 optional 处理。本地开发环境未提供矩阵安装时 SHALL 跳过校验并正常启动。

#### Scenario: 树不一致拒绝启动
- **WHEN** 镜像内安装树与 lock 存在名单外偏差（如缺失一个插件包）且未设置逃生口
- **THEN** 进程启动失败退出，日志以包级 diff 指明偏差
- **AND** 不出现"dsh 子进程起来后在会话中才暴露 ERR_MODULE_NOT_FOUND"的晚期失败

#### Scenario: 剪枝缺席放行
- **WHEN** 安装树缺失的包恰为剪枝名单内条目
- **THEN** 启动正常，日志保留该缺席的剪枝标记（可区分于意外缺失）

#### Scenario: optional 缺席放行且与剪枝区分
- **WHEN** 安装树缺失的包在 lock 中仅有 `optional: true` 条目（如 sharp/emnapi 的 wasm32 变体）
- **THEN** 启动正常，日志以独立的 optional 标记列出该缺席
- **AND** 该缺席既不计入「名单外缺失」，也不被写成剪枝（两者的成因不同，混为一谈会让真正的漂移失去区分度）

#### Scenario: 逃生口
- **WHEN** 设置 `DSH_MATRIX_OVERRIDE=1` 且树与 lock 存在偏差
- **THEN** 进程照常启动，日志保留完整偏差报告与逃生口标记

#### Scenario: 一致正常启动
- **WHEN** 安装树与 lock 完全一致（含剪枝后状态）
- **THEN** 启动正常，不产生偏差告警

#### Scenario: 无矩阵的开发环境
- **WHEN** 本地开发环境未通过矩阵安装 dsh（无冻结 lock 可比对）
- **THEN** 校验跳过，启动不受影响
