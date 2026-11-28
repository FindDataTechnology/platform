# Spec Delta

## ADDED Requirements

### Requirement: Linux 上不注册常驻管家，如实说明

在 Linux 上，常驻管家（steward）的安装入口 SHALL 报告「本平台暂不支持常驻」，并 SHALL
给出具体原因（自更新会替换运行文件、缺少稳定安装路径与系统级自启注册方式）。实现 MUST NOT
写入指向临时挂载路径的自启单元，MUST NOT 把未注册状态报告为已注册或运行中。应用其余功能
（含窗口内会话、手动检查更新）SHALL 不受影响。

#### Scenario: 安装入口给出具名原因

- **WHEN** Linux 用户在设置面点击安装常驻管家
- **THEN** 界面显示「本平台暂不支持常驻」及原因，不出现成功态

#### Scenario: 不留下无效自启单元

- **WHEN** Linux 用户尝试安装常驻管家
- **THEN** 系统上没有新增任何指向应用临时挂载路径的自启条目

#### Scenario: 状态面无假绿

- **WHEN** Linux 用户在常驻面板查看状态
- **THEN** 状态为明确的不支持态，不显示「运行中」或「已注册」
