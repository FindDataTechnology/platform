# Tasks

## 1. 磁盘前置门

- [ ] 1.1 `facet/cli/facet.js`：`facet install` / `facet key provision` 写盘前检查目标盘可用空间（默认 1GB，env 可配），不足时明确中文报错 + 安全清理建议（npm-cache/Temp/旧日志），不继续写盘
- [ ] 1.2 单测：模拟低磁盘（注入 statfs）验证命令在写盘前拒绝、错误信息含阈值与清理建议

## 2. FACET_HOME 可见性与离线指引

- [ ] 2.1 `facet doctor` 显示当前 FACET_HOME 与实际数据落盘路径；未设置时显示默认路径
- [ ] 2.2 npm 全局安装失败提示/文档补离线路径：本地 tarball、镜像源、FACET_HOME 指向非系统盘

## 3. Windows 真机探测脚本

- [ ] 3.1 新增 `scripts/probe-windows-local.ps1`（只读）：OS 版本、盘面、PATH 中 node/npm/git/facet/opencode、ConPTY、长路径（注册表 + 实测）、TEMP/C 写权限、facet doctor 输出
- [ ] 3.2 在 windows-admin 真跑，报告记录实测基线（当前 C 盘 0 字节、node v24.20/npm 11.19/git 2.55、opencode 进程在跑但 CLI 不在 PATH、ConPTY PASS、长路径 370 字符 PASS）

## 4. 验收（真机）

- [ ] 4.1 windows-admin 磁盘满时 facet 写盘命令被门拦截，报明确「磁盘不足」而非 ENOSPC tar 乱码
- [ ] 4.2 释放 ≥2GB 后 `npm i -g facet@0.5.3` 成功、`facet --version` 可用（磁盘释放仅清 npm-cache/Temp 等安全缓存，不动用户数据）
- [ ] 4.3 `facet doctor` 在 Windows 上识别 harness/两把键/tide 台账，显示 FACET_HOME
- [ ] 4.4 配合 dsh-custom-provider change，本地 stub + `facet chat --harness dsh` 真跑非空
- [ ] 4.5 `openspec validate facet-windows-local-compat --strict` 通过；archive 前备份 specs；archive 并提交

## Workflow follow-up

- compat-matrix 文档补「Windows 真机实测行」（由 compat-matrix change 统一管理）
- 技能：facet-install / facet-doctor 补 Windows 磁盘门与离线安装说明（并入 skills-alignment tasks）

## 当前真机基线（windows-admin，12-10 实测）

OS Windows 10 LTSC 19044 x64 / node v24.20.0 / npm 11.19.0 / git 2.55.0.windows.5 / ConPTY OK / 长路径 370 字符 OK（LongPathsEnabled=1）/ C: 与 TEMP 可写 / C 盘 85844815872 used, 0 free / opencode 三进程在跑但 CLI 不在 PATH / facet 未安装（npm i -g 因 ENOSPC 失败）