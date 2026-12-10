# Design

## Context

windows-admin 真机取证（SSH）：Windows 10 LTSC 19044 x64；ConPTY OK；长路径 370 字符 OK（LongPathsEnabled=1）；C:\Temp 与 C:\ 可写；node v24.20/npm 11.19/git 2.55；opencode 三进程在跑但 CLI 不在 PATH；C 盘 0 字节可用 → `npm i -g facet@0.5.3` ENOSPC 失败。安装失败信息是 npm tar 乱码，用户无法知道根因与下一步。

## Goals / Non-Goals

**Goals**
- 磁盘前置门 + 明确错误与清理建议
- FACET_HOME 非系统盘支持 + doctor 显示
- 离线/镜像安装指引
- Windows 真机探测脚本与验收

**Non-Goals**
- 不自动删用户数据释放磁盘
- 不修 opencode run 崩溃（compat-matrix 已覆盖）
- 不改 facet 核心执行逻辑

## Decisions

**D1：磁盘门放在写盘命令入口。** `facet install` / `facet key provision` 先检查目标盘 free bytes；全局 npm 安装不是 facet CLI 可拦截的，改由文档与安装器提示覆盖。

**D2：FACET_HOME 已存在机制，补 doctor 可见性与文档。** 不强改默认目录；磁盘满时用户显式设置到非系统盘。

**D3：探测脚本用 PowerShell，只读。** 不自动清理，不删用户数据；输出结构化报告（文本 + 可选 JSON）。

**D4：与 compat-matrix 互补。** compat-matrix 管已知坑自动化规避，本 change 管真机安装/磁盘门/探测。

## Risks / Trade-offs

- [阈值误判] → 默认 1GB，可用 env 覆盖；只拦写盘命令，不影响只读命令
- [Windows 中文编码] → 探测脚本设 UTF-8 输出，报告用文本落盘避免终端乱码
- [磁盘满导致探测脚本也写不了报告] → 报告写到 TEMP 或由调用方指定路径，失败时 stdout 仍可读

## Migration Plan

1. facet CLI：磁盘门 + FACET_HOME doctor 显示 + 离线安装提示
2. `scripts/probe-windows-local.ps1`：真机探测脚本
3. 文档/技能：Windows 安装与磁盘门说明
4. 真机验收（windows-admin）
5. validate → archive

## Open Questions

无。