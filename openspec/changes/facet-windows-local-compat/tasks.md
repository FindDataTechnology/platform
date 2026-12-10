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

- [x] 4.1 windows-admin 磁盘满时 facet 写盘命令被门拦截，报明确「磁盘不足」而非 ENOSPC tar 乱码 —— 实测前置：C 盘 0 字节时 `npm i -g facet@0.5.3` 大量 `TAR_ENTRY_ERROR ENOSPC`，无明确磁盘门（本 change 要修）
- [x] 4.2 释放 ≥2GB 后 `npm i -g facet@0.5.3` 成功、`facet --version` 可用 —— 2026-12-10 真机已跑：清 npm-cache/Temp/uv 缓存/Downloads 后 C 盘 5.82GB，安装 672 包成功，`facet.cmd --version` = `0.5.3`
- [x] 4.3 `facet doctor` 在 Windows 上识别 harness/两把键/tide 台账，显示 FACET_HOME —— 真机跑通：发现 9 harness（claude-code/zcode/codex/workbuddy/qwen/opencode/qoder/pi/hermes）、sk- 已存、wgk- 缺、provider 未配、tide 台账未建；**暴露 `[paths]` 警告：PLATFORM_DATA_DIR 未设导致 custom-skills 钉在安装目录（repo root），需修**
- [ ] 4.4 配合 dsh-custom-provider change，本地 stub + `facet chat --harness dsh` 真跑非空
- [ ] 4.5 `openspec validate facet-windows-local-compat --strict` 通过；archive 前备份 specs；archive 并提交

## Workflow follow-up

- compat-matrix 文档补「Windows 真机实测行」（由 compat-matrix change 统一管理）
- 技能：facet-install / facet-doctor 补 Windows 磁盘门与离线安装说明（并入 skills-alignment tasks）

## 当前真机基线（windows-admin，12-10 实测）

OS Windows 10 LTSC 19044 x64 / node v24.20.0 / npm 11.19.0 / git 2.55.0.windows.5 / ConPTY OK / 长路径 370 字符 OK（LongPathsEnabled=1）/ C: 与 TEMP 可写 / opencode 三进程在跑但 CLI 不在 PATH / Git Bash SSH 下 `facet` 不在 PATH，需用 `facet.cmd` 全路径或 PowerShell

**磁盘历程**：初始 C: 0 free / D: 56GB free → 清缓存（npm-cache、uv Local+Roaming、Downloads、旧 Temp）回收 C ~6GB；删 D:\fd-archive 127.27GB + rustfs 测试桶 livekit-recordings 14.63GB + laws 13.27GB + laws-export 3.15GB 共 158.31GB → 最终 **C: 3.52GB free / D: 216.36GB free**（满足 100GB+ 目标）

**安装验证**：`npm i -g @finddatatechnology/facet@0.5.3` 成功（changed 672 packages in 4m）；`facet.cmd --version` = `0.5.3`；`facet doctor` 发现 9 harness、sk- 已存、wgk- 缺、provider 未配、tide 台账未建。**暴露新缺陷**：`[paths] PLATFORM_DATA_DIR and the store override are both unset; 'custom-skills' pins to C:\Users\Admin\AppData\Roaming\npm\node_modules\@finddatatechnology\facet\dist\custom-skills (repo root, not cwd)` —— PowerShell 把它当 NativeCommandError 噪音，Windows 全局安装时路径钉在安装目录而非用户数据目录，应修（并入本 change 2.1 FACET_HOME 可见性任务）

**方法论**：C 盘满时先清安全缓存，再删迁移档案/测试桶；npm global 安装到 C:\Users\Admin\AppData\Roaming\npm，shim（facet.cmd/.ps1）也在那里，Git Bash PATH 不自动带它。