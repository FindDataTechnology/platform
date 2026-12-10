# Proposal

## Why

windows-admin 真机实测（100.64.0.5，Windows 10 LTSC 19044 x64）：ConPTY 可用、长路径 370 字符可用（LongPathsEnabled=1）、C:/TEMP 可写、node v24.20/npm 11.19/git 2.55 正常；opencode 进程在跑但 CLI 不在 PATH。**但 C 盘已满（0 字节可用），`npm install -g @finddatatechnology/facet@0.5.3` 因 ENOSPC 失败**。这是「上百台机器本地好用」的真实落地障碍：安装器/首装流程没有磁盘前置检查、失败信息指向 npm tar 错误而非「磁盘满」，也没有低磁盘时的降级安装路径。此外 Windows 的 CLI shim（.cmd）、PATH、进程树、opencode `run` 崩溃等坑已在 compat-matrix change 记录，但真机安装验证与磁盘门尚未闭环。

## What Changes

- **安装前置磁盘门**：`facet install` / `facet key provision` / 文档中的 `npm i -g` 路径前置检查目标盘可用空间（阈值 ≥ 1GB 或按包大小估算），不足时明确报「磁盘空间不足，需释放 ≥N GB」并给出可安全清理的缓存路径（npm-cache、Temp）
- **离线/镜像安装指引**：当 npm 全局安装失败（ENOSPC、网络不可达、权限不足）时，指引到离线包/本地 tarball 安装路径，并支持 `FACET_HOME` 指向非系统盘目录
- **Windows 真机兼容测试矩阵**：在 windows-admin 上真跑 `facet install` / `facet doctor` / `facet chat --harness dsh --prompt ping`（配合本地 stub），记录路径/ConPTY/进程树/shim 的实际行为与坑
- **Windows 路径与 shim 处理**：确认 `facet` 的 `.cmd` shim 在 PATH 中可用；`spawn(..., shell: process.platform==='win32')` 的路径显式处理；opencode `run` 崩溃时自动降级到 serve API 的提示（已有 compat-matrix 自动化规避，本 change只验收）
- **磁盘释放指引**：不改变用户数据，仅给出安全清理建议（npm-cache、Temp、旧日志），由用户/运维执行

## Capabilities

### New Capabilities
- `facet-windows-local-compat`: Windows 本地落地的磁盘前置门、离线安装路径、真机兼容测试与路径/shim/进程树验收。

### Modified Capabilities

（无——不改 facet 核心逻辑，只补安装前置检查与 Windows 真机验收）

## Impact

- `facet/cli/facet.js`：安装/key provision 前置磁盘检查与错误提示；`FACET_HOME` 非系统盘支持提示
- `docs/ecosystem/harness-compat-matrix.md`（compat-matrix change 产出）：补 Windows 真机实测行
- 真机测试脚本：`scripts/probe-windows-local.ps1`（读环境、跑 doctor、写报告）
- 技能：facet-install / facet-doctor 补 Windows 磁盘门与离线安装说明

## 验收判据（真机）
1. windows-admin 磁盘满时 `npm i -g facet` / `facet install` 报明确「磁盘不足」而非 npm tar 乱码
2. 释放 ≥2GB 后 `npm i -g facet@0.5.3` 成功，`facet --version` 可用
3. `facet doctor` 在 Windows 上正确识别 harness（opencode/ZCode/WorkBuddy）、两把键状态、tide 台账
4. 长路径/ConPTY/TEMP 写权限探针 PASS
5. 配合本地 stub，`facet chat --harness dsh` 真跑非空（dsh-custom-provider change 落地后）

## 非目标
- 不自动删除用户数据释放磁盘（只给建议）
- 不在本 change 修复 opencode run 崩溃（compat-matrix 已覆盖）