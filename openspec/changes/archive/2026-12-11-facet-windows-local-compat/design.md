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

## Implementation Notes (2026-12-10)

- **门的形状**：一个纯裁决 `evaluateDiskGate({freeBytes, requiredBytes, target, command, platform, home})` → `{ok, measured, freeBytes, requiredBytes, deficitBytes, text, advice[]}`；一个探针 `readFreeBytes(target, {statfsFn, existsFn})` 负责"目标目录还不存在时向上找最近存在的祖先"；一个入口 `assertDiskRoom()` 把两者接起来，盘不够就抛 `code:"DISK_FULL"` 并带上整份裁决。注入 `statfsFn` 是测试缝：模拟满盘不需要真把盘写满。
- **fail open 而非 fail closed**：量不到盘（statfs 抛错、返回的形状不认识、`bavail` 为 null）一律**放行**并在 doctor 里如实写"量不到"。理由同 Risks：只读命令不该被一个奇怪的卷拦死，而"null 当 0"会把正常机器判成满盘。
- **`--json` 是契约**：磁盘满输出 `{ok:false, error:"disk-full", message, disk:{…}}`，不是一段中文散文——机器调用方不该靠正则认错。
- **doctor 变三态**：`✓ / ✗ / !`。`!` 是建议（如 `PLATFORM_DATA_DIR` 未设），只解释不改退出码；`✗` 才决定「下一步」与 exit 1。新增行都只读：探针只 `statfs`，不 mkdir。
- **`[paths]` 的 pin 只做到"可见"**：`paths.js:51-62` 在 `PLATFORM_DATA_DIR` 未设时把 `custom-skills` 钉到 REPO_ROOT 并 `console.warn` 一次，模块加载期就执行，facet.js 无法插手（ESM 先求值 import）。本 change 让 doctor 把这层关系显示成一行 `!`；修 pin 需要动 `paths.js`，另行开刀（见 tasks.md「本轮遗留」）。
- **探测脚本暂存路径**：本轮改动白名单只含 `facet/cli/facet.*` 与 change 目录，`scripts/` 不在其中，所以 `probe-windows-local.ps1` 落在 `openspec/changes/facet-windows-local-compat/scripts/`，内容即最终内容，归档时移动即可（tasks 3.1）。

## Open Questions

无。