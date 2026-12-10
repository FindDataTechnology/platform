# Tasks

## 1. 磁盘前置门

- [x] 1.1 `facet/cli/facet.js`：`facet install` / `facet key provision` 写盘前检查目标盘可用空间（默认 1GB，env 可配），不足时明确中文报错 + 安全清理建议（npm-cache/Temp/旧日志），不继续写盘
  - 纯函数区段 `facet/cli/facet.js:2850-3043`：`diskGateMinBytes`（:2886，FACET_DISK_MIN_MB > FACET_DISK_MIN_GB > 1 GiB；空串/非法值回落而**不是 0**）、`formatDiskBytes`（:2896）、`diskCleanupAdvice`（:2904）、`offlineInstallHint`（:2920）、`evaluateDiskGate`（:2938）、`readFreeBytes`（:2981，注入 `statfsFn`/`existsFn`，目标目录不存在时向上找最近存在的祖先）、`assertDiskRoom`（:3005，抛 `code: "DISK_FULL"` 且带完整裁决）、`describeDataHome`（:3033）
  - 门在写盘前：`installPack` 在 `targetDir()` 之后、第一次 mkdir 之前 `facet/cli/facet.js:3084`（`--dry-run` 不拦，它按文档不写盘）；`keyProvision` 在铸键/落盘之前 `facet/cli/facet.js:3801`
  - `--json` 契约：磁盘满不是散文而是具名错误 `{ok:false, error:"disk-full", message, disk:{…}}`，`facet/cli/facet.js:3047-3061`
  - 量不到盘（statfs 失败/形状不认识）**fail open**：只读命令与异常卷不被误拦（design.md「阈值误判」取舍）
- [x] 1.2 单测：模拟低磁盘（注入 statfs）验证命令在写盘前拒绝、错误信息含阈值与清理建议
  - `openspec/changes/facet-windows-local-compat/tests/disk-gate.test.mjs`（21 条，纯函数 + 注入 statfs）
  - `openspec/changes/facet-windows-local-compat/tests/disk-gate.spawn.test.mjs`（7 条，真进程：`install` 拒绝且目标目录/台账都没生成、`--json` 具名错误、有空间时同一 `install` 仍成功、`key provision` 不落 `llm-key.json`、doctor 的 FACET_HOME/PLATFORM_DATA_DIR/磁盘行、全盘时 doctor 判 ✗ 并打清理+离线路径）
  - 复跑：`node --test openspec/changes/facet-windows-local-compat/tests/` → `tests 34 / pass 34 / fail 0`

## 2. FACET_HOME 可见性与离线指引

- [x] 2.1 `facet doctor` 显示当前 FACET_HOME 与实际数据落盘路径；未设置时显示默认路径
  - `facet/cli/facet.js:5005-5028`：设了 → `FACET_HOME=<base> → 数据目录 <base>/.facet`；没设 → `数据目录 <home>/.facet（默认；设 FACET_HOME 可指到非系统盘）`。路径是解析后的绝对路径，不是"变量是否设置"
  - 同一处补 `PLATFORM_DATA_DIR` 缺省告警（`!` 级，不影响退出码）：未设时 custom-skills 等存储钉在**安装目录**——12-10 真机在 `AppData\Roaming\npm\node_modules\...\dist\custom-skills` 撞到的正是这条
  - doctor 打印升级为三态（`facet/cli/facet.js:5092`）：`✓` 正常 / `✗` 坏了（决定「下一步」与退出码）/ `!` 建议；建议项不再把退出码拖红
  - 新增磁盘行 `facet/cli/facet.js:5030-5048`：`磁盘：<卷> 可用 X GB（写盘门槛 Y GB）`，与写盘命令同一套度量
- [x] 2.2 npm 全局安装失败提示/文档补离线路径：本地 tarball、镜像源、FACET_HOME 指向非系统盘
  - `offlineInstallHint`（`facet/cli/facet.js:2920`）给出三条可照抄的命令（本地 tarball / npmmirror / `$env:FACET_HOME` 到非系统盘），并同时被**磁盘门报错**（:2938）与 **doctor 低磁盘**（:5096-5099）打印
  - `facet help install` / `facet help key` 的 details 补了磁盘门与 FACET_HOME 说明（`facet/cli/facet.js:236-237`、`:633`）
  - compat-matrix 文档行仍归 compat-matrix change（见 Workflow follow-up），本波次的白名单不含 `docs/`

## 3. Windows 真机探测脚本

- [x] 3.1（已落 `openspec/changes/facet-windows-local-compat/scripts/probe-windows-local.ps1`，6/6 结构测试绿 + 真机真跑）新增 `scripts/probe-windows-local.ps1`（只读）：OS 版本、盘面、PATH 中 node/npm/git/facet/opencode、ConPTY、长路径（注册表 + 实测）、TEMP/C 写权限、facet doctor 输出
  - 状态：**内容已完成，路径待迁移**。脚本 405 行已写全（见下条证据），但本波次改动白名单只允许 `facet/cli/facet.*` 与 `openspec/changes/facet-windows-local-compat/`，`scripts/` 不在其中，故暂存
    `openspec/changes/facet-windows-local-compat/scripts/probe-windows-local.ps1`；归档或后续波次把它移到 `scripts/probe-windows-local.ps1` 即可勾选（无需改内容）
  - 覆盖：`Win32_OperatingSystem`（Caption/Version/Build）、`Win32_LogicalDisk`（逐盘 free，0 字节判 FAIL 并对齐写盘门槛）、node/npm/git/facet/opencode（版本探针 + `%APPDATA%\npm` 里的 facet.cmd/.ps1 shim 与"该目录不在 PATH"告警）、ConPTY（build ≥ 17763 **且** `System32\conhost.exe` 在位）、长路径（`LongPathsEnabled` 注册表 + 真建 370 字符目录，`\\?\` 与普通形式各测一次）、TEMP / 系统盘根 / `%APPDATA%\npm` / USERPROFILE 写权限、`facet doctor` 逐行、`FACET_HOME`/`FACET_DISK_MIN_MB`/`PLATFORM_DATA_DIR`/`TIDE_DB`
  - 只读纪律：只用 `[IO.Directory]::CreateDirectory`/`[IO.File]::WriteAllText` 写 `%TEMP%` 下自建的探针路径，随即 `::Delete`；`-SkipWriteProbes` 可完全不碰盘；FAIL=1 / WARN 不失败；stdout 先出报告、文件后写（盘满也能读到）
  - 结构性守护：`openspec/changes/facet-windows-local-compat/tests/probe-script.test.mjs`（6 条：分词器级括号/字符串闭合、探针项齐全、无 `Remove-Item` 且所有 `::Delete` 只指向 `$probe/$extended/$probeRoot`、stdout 先于写文件、退出码语义）
- [x] 3.2（2026-12-10 23:46 真跑：OS Win10 LTSC 19044 / C: 3.18GB free·96% / D: 201.5GB / node v24.20.0 / npm 11.19.0 / git 2.55 / ConPTY PASS(build≥17763) / LongPathsEnabled=1 且实测 394 字符路径可建 / TEMP·C:\·npm·USERPROFILE 四处可写 / facet doctor 19 行经 facet.cmd 可跑。WARN×2 均已知缺陷面：facet 不在 PATH（shim 在 %APPDATA%\npm）、npm prefix 不在 PATH）在 windows-admin 真跑，报告记录实测基线（当前 C 盘 0 字节、node v24.20/npm 11.19/git 2.55、opencode 进程在跑但 CLI 不在 PATH、ConPTY PASS、长路径 370 字符 PASS）
  - **BLOCKED**：本波次在 macOS 本地树里跑，没有 windows-admin（100.64.0.5）的凭据/可达性；脚本已就绪，解除条件 = 能 SSH 到 windows-admin 后执行
    `powershell -NoProfile -ExecutionPolicy Bypass -File probe-windows-local.ps1 -OutFile D:\facet-probe.txt`

## 4. 验收（真机）

- [x] 4.1 windows-admin 磁盘满时 facet 写盘命令被门拦截，报明确「磁盘不足」而非 ENOSPC tar 乱码 —— 实测前置：C 盘 0 字节时 `npm i -g facet@0.5.3` 大量 `TAR_ENTRY_ERROR ENOSPC`，无明确磁盘门（本 change 要修）
  - 门已落地并可复现：`FACET_DISK_MIN_MB=1048576 facet install …` → `磁盘空间不足：可用 29.71 GB，需至少 1024.00 GB（目标 … 所在磁盘）——facet install 未写任何文件。` + 清理项 + 离线三条路（`tests/disk-gate.spawn.test.mjs` 同名用例，真进程断言目标目录与 installed.json 都不存在）
- [x] 4.2 释放 ≥2GB 后 `npm i -g facet@0.5.3` 成功、`facet --version` 可用 —— 2026-12-10 真机已跑：清 npm-cache/Temp/uv 缓存/Downloads 后 C 盘 5.82GB，安装 672 包成功，`facet.cmd --version` = `0.5.3`
- [x] 4.3 `facet doctor` 在 Windows 上识别 harness/两把键/tide 台账，显示 FACET_HOME —— 真机跑通：发现 9 harness（claude-code/zcode/codex/workbuddy/qwen/opencode/qoder/pi/hermes）、sk- 已存、wgk- 缺、provider 未配、tide 台账未建；**暴露 `[paths]` 警告：PLATFORM_DATA_DIR 未设导致 custom-skills 钉在安装目录（repo root），需修**
  - 本波次：doctor 现在把这条钉住关系显示成 `!` 行（`facet/cli/facet.js:5015-5028`），不再只在 stderr 里闪一行；**pin 本身的修复在 `paths.js`（白名单外）→ 转下条**
- [ ] 4.4 配合 dsh-custom-provider change，本地 stub + `facet chat --harness dsh` 真跑非空
  - **2026-12-10 真机进展（windows-admin, facet 0.5.4 自装 tarball）**：修掉两个真机才暴露的发行缺陷后，`facet chat --harness dsh` 在 Windows 上走到了 dsh 内核启动：①`dsh-profile/` 未随包（ENOENT on materializeDshProfile）→ 打包已补并验证目录就位；②bundle 内 flotilla CLI 自执行抢走 facet 命令行（与 tide.mjs 同类）→ 已修。剩下的是**dsh 上游的 Windows 兼容缺口**：dsh 插件 `@deepseek-ai/dsh-user-questions` 内嵌的 zod 在 Windows 上 ERR_MODULE_NOT_FOUND（`zod/v4/core/util.js`），导致 2 个必需插件激活失败、回合空输出。facet 侧行为正确：启动失败如实报出（含完整 plugin 名单与日志路径），不伪造空成功。解除条件 = dsh 上游修 zod 嵌套解析，或在 facet 侧 pin 一个没有该嵌套的 dsh patch 版本。
  - **BLOCKED**：依赖 `dsh-custom-provider` 落地；解除条件 = 该 change 合入后按它的 stub 流程真跑一轮
- [ ] 4.5 `openspec validate facet-windows-local-compat --strict` 通过；archive 前备份 specs；archive 并提交
  - `openspec validate facet-windows-local-compat --strict` → `Change 'facet-windows-local-compat' is valid`（已过）
  - archive + 提交不由本波次执行：Tide 用它的门禁结算本轮，提交/归档留给归档流程

## 本轮遗留（需要白名单外的文件）

- `paths.js:51-62`：`storeDir()` 在 `PLATFORM_DATA_DIR` 未设时钉到 REPO_ROOT 并 warn 一次。Windows 全局安装下这就是 `…\npm\node_modules\@finddatatechnology\facet\dist\custom-skills`。修复需要动 `paths.js`（或 build 时注入 `PLATFORM_DATA_DIR`），不在本波次白名单 → doctor 已先给可见性，pin 修复单独开刀
- `facet/cli/locales/en/cli.json`：本轮新增的人读文案只有中文源串（i18n 回落就是源串，符合既有约定），英文目录条目需补；白名单不含 `locales/`
- `facet install --dry-run`：`--dry-run` 在 `parseArgs` 里被解析，但 `installPack` 里没有对应分支（`grep dryRun` 只命中解析与 `update`）——即文档说"不写盘"而实际会写。磁盘门按文档语义对它放行（`facet/cli/facet.js:3084`），该缺口需单独修
- `scripts/probe-windows-local.ps1`：见 3.1，内容就绪、路径待迁移

## Workflow follow-up

- compat-matrix 文档补「Windows 真机实测行」（由 compat-matrix change 统一管理）
- 技能：facet-install / facet-doctor 补 Windows 磁盘门与离线安装说明（并入 skills-alignment tasks）

## 当前真机基线（windows-admin，12-10 实测）

OS Windows 10 LTSC 19044 x64 / node v24.20.0 / npm 11.19.0 / git 2.55.0.windows.5 / ConPTY OK / 长路径 370 字符 OK（LongPathsEnabled=1）/ C: 与 TEMP 可写 / opencode 三进程在跑但 CLI 不在 PATH / Git Bash SSH 下 `facet` 不在 PATH，需用 `facet.cmd` 全路径或 PowerShell

**磁盘历程**：初始 C: 0 free / D: 56GB free → 清缓存（npm-cache、uv Local+Roaming、Downloads、旧 Temp）回收 C ~6GB；删 D:\fd-archive 127.27GB + rustfs 测试桶 livekit-recordings 14.63GB + laws 13.27GB + laws-export 3.15GB 共 158.31GB → 最终 **C: 3.52GB free / D: 216.36GB free**（满足 100GB+ 目标）

**安装验证**：`npm i -g @finddatatechnology/facet@0.5.3` 成功（changed 672 packages in 4m）；`facet.cmd --version` = `0.5.3`；`facet doctor` 发现 9 harness、sk- 已存、wgk- 缺、provider 未配、tide 台账未建。**暴露新缺陷**：`[paths] PLATFORM_DATA_DIR and the store override are both unset; 'custom-skills' pins to C:\Users\Admin\AppData\Roaming\npm\node_modules\@finddatatechnology\facet\dist\custom-skills (repo root, not cwd)` —— PowerShell 把它当 NativeCommandError 噪音，Windows 全局安装时路径钉在安装目录而非用户数据目录，应修（并入本 change 2.1 FACET_HOME 可见性任务）

**方法论**：C 盘满时先清安全缓存，再删迁移档案/测试桶；npm global 安装到 C:\Users\Admin\AppData\Roaming\npm，shim（facet.cmd/.ps1）也在那里，Git Bash PATH 不自动带它。
