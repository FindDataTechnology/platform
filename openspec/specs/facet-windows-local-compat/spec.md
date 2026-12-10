# facet-windows-local-compat Specification

## Purpose
facet 在 Windows 本地安装与运行 SHALL 有磁盘前置门、明确的失败指引、非系统盘数据目录支持，以及真机兼容验收（路径/ConPTY/shim/进程树）。

## Requirements

### Requirement: 安装前置磁盘门

`facet install` / `facet key provision` SHALL 在执行写盘前检查目标盘可用空间：低于阈值（默认 1GB，可按包大小配置）时 MUST 拒绝并以明确中文报错「磁盘空间不足：可用 X GB，需至少 Y GB」；错误提示 SHALL 给出安全清理建议（npm-cache、Temp、旧日志路径），MUST NOT 在磁盘满时继续写盘。

#### Scenario: Windows C 盘 0 字节可用
- **WHEN** 用户在 C 盘剩余 0 字节的 Windows 机器执行 facet 安装/key provision
- **THEN** 命令在写盘前报「磁盘空间不足」并给清理建议，不产生 ENOSPC 的 npm tar 乱码

### Requirement: 非系统盘数据目录配置

facet SHALL 支持通过 `FACET_HOME` 将数据目录指向非系统盘；`facet doctor` SHALL 显示当前 `FACET_HOME` 与实际落盘路径，便于磁盘满时迁移。

#### Scenario: C 盘满、D 盘可用
- **WHEN** 用户设置 `FACET_HOME=D:\facet-home` 后运行 `facet doctor`
- **THEN** doctor 显示数据目录为 D 盘路径，后续会话/凭据/台账写入 D 盘而非 C 盘

### Requirement: 离线/镜像安装指引

当 npm 全局安装失败（ENOSPC / 网络不可达 / EACCES）时，文档与 CLI 提示 SHALL 给出离线安装路径（本地 tarball `npm i -g ./facet-x.tgz`、镜像源、`FACET_HOME` 指向非系统盘）。

#### Scenario: npm 安装 ENOSPC
- **WHEN** `npm i -g @finddatatechnology/facet` 因磁盘满失败
- **THEN** 用户能从报错/文档找到「释放磁盘 或 用本地 tarball + FACET_HOME 指向非系统盘」的可执行路径

### Requirement: Windows 真机兼容验收

SHALL 提供 `scripts/probe-windows-local.ps1`，在 Windows 真机只读探测：OS 版本、盘面剩余、PATH 中的 node/npm/git/facet/opencode、ConPTY、长路径注册表与实测、TEMP/C 盘写权限、facet doctor 输出；探测结果写报告供验收。

#### Scenario: windows-admin 真机探测
- **WHEN** 在 windows-admin（100.64.0.5）运行 probe-windows-local.ps1
- **THEN** 报告记录：ConPTY PASS、长路径 370 字符 PASS、TEMP 写 PASS、C 盘 0 字节 FAIL（磁盘门应拦截安装）、opencode 进程在跑但 CLI 不在 PATH
