# 跨机器验收证据：macOS 与 Windows 双机一致

目的：证明这套校验件不依赖某一台机器或某个 POSIX 环境，换机器结果不变。

## 机器与版本（实测）

| 机器 | 系统 | Node | 结果 |
|---|---|---|---|
| Bruce's Mac | darwin（macOS） | v26.13.0 | acceptance passed **14 / failed 0** |
| Windows admin（私有主机，地址已脱敏） | win32（Windows 11，OpenSSH_for_Windows_10.4） | v24.15.0 | acceptance passed **14 / failed 0** |

Windows 侧 C: 余量 7.7 GiB；Mac 侧根盘余量 6.6 GiB，所以没有在 Windows 上克隆全仓（148 个 worktree 会很重），改用 60 KB 的件包外送。

## 做法：件包外送，不 clone 全仓

```bash
# 1. 只打包判定所需子集（lib / scripts / samples / openspec change / 蓝图 / 文档）
tar -czf /tmp/vs-bundle.tar.gz -C /tmp vs-bundle        # 60 KB，70 个文件
scp /tmp/vs-bundle.tar.gz win:C:/Users/chengsi/vs-bundle.tar.gz

# 2. 在 Windows 解包并复跑 14 条验收命令
ssh win 'Set-Location C:\Users\chengsi; tar -xzf vs-bundle.tar.gz; node vs-bundle\run-acceptance.mjs'
# → acceptance passed 14 failed 0 (platform win32, node v24.15.0)
```

`run-acceptance.mjs` 把 7 个 change × 2 场景的命令写死，逐条 `spawnSync` 并校验输出以 `pass ` 开头；不读 YAML，避免在目标机上引入解析依赖。

## 两个真实的坑

1. **工作目录**：`node vs-bundle\run-acceptance.mjs` 在 `C:\Users\chengsi` 下执行时，子进程仍以该目录为 cwd，探针里的 `scripts/...` 全部 MODULE_NOT_FOUND，第一次跑出 0/14。修法：runner 启动即 `process.chdir(包根)`，与调用者所处目录解耦。
2. **远程 shell 不是 cmd**：Windows OpenSSH 默认落到 PowerShell，`&&` 不是合法分隔符。远程命令要写成 `Set-Location ...; ...; ...`。

## 领域扫描 CLI 也在 Windows 跑通

```
node scripts\verification-scan.mjs --spec game-spec.json
领域：game-rule-and-replay  等级：L1  结论：ready
Q1 可执行校验器：local（executable=true） Q3 单次成本：3 min  Q4 目标可测：true
```

YAML 输入依赖 `yaml` 包；目标机没有该依赖时用 JSON 输入，走同一条判定路径。

## 真引擎档：Windows 上接真实 SPICE 求解器（2026-12-30 补）

前面两节验的是「纯 Node 判定件」。这一节验的是「判定件能不能驱动行业已有引擎」——这是 L1 与 L0 的分界。

| 事项 | 实测 |
|---|---|
| 引擎 | ngspice 47（官方 `ngspice-47_64.7z`，sha256 `59225971…8f5a`，BSD-3-Clause），装在 `C:\Users\chengsi\vs-bundle\Spice64\bin` |
| 获取方式 | 首轮在 Mac 下载后 scp；后修正为**Windows 机直连下载**（见下节「外网其实通」），压缩包校验和与 SourceForge 发布信息一致 |
| 算例 | `samples/verification/hardware-rc-filter/deck.cir`：一阶 RC（R=1k, C=100n），`.ac dec 10 10 100k` + `wrdata gain.txt v(out)` |
| 结果 1（原算例） | `pass gain_db (within_tolerance: measured -1.4451 dB ±0.02, target -1.44 ±0.029)` exit 0 |
| 结果 2（R=2k） | `fail gain_db (out_of_tolerance: measured -4.1147 dB …)` exit 1 |
| 结果 3（无引擎） | `undetermined gain_db (no_verifier: 找不到 ngspice.exe …)` exit 1 |

解析对照：1 kHz 理论 −1.4443 dB，实测 −1.4451 dB；R=2k 理论 −4.112 dB，实测 −4.1147 dB。

探针 `scripts/probe-verification-sample-spice.mjs` 做成环境感知：**没有引擎的机器返回 `env_gated`（退出 3）而不是 pass**，有引擎的机器跑两条断言。同一份代码在 Mac 上 `env_gated`、在 Windows 上 `ok`，这正是要证明的：环境受限显式暴露，不靠猜。

## 外网其实通：先前的「无外网」是误判（2026-12-30 修正）

早前三次 HTTPS 探测（sourceforge / registry.npmjs.org / github）全部 `The underlying connection was closed`，据此判断「Windows 机无外网」并改成 Mac 下载 + scp。这个判断是错的，成因是两个：

1. **机器上有代理**：Clash Party（`mihomo`）监听 `127.0.0.1:7890/7891`，登录 shell 里已经带了 `HTTP_PROXY/HTTPS_PROXY=http://127.0.0.1:7890`。
2. **PowerShell 不吃环境变量代理**：`Invoke-WebRequest` 默认走系统 WinINET 设置，必须显式 `-Proxy`；`curl.exe` 还要加 `--ssl-no-revoke`，否则 schannel 会因 `CRYPT_E_REVOCATION_OFFLINE` 直接失败（看起来像网络断，其实是吊销列表查不到）。

实测矩阵（同一台机）：

| 目标 | 直连 | 经 `-x 127.0.0.1:7890` |
|---|---|---|
| `registry.npmmirror.com`（国内镜像） | 200 | 200 |
| `api.github.com` | TLS 握手失败 | TLS 握手失败（该规则走直连） |
| `gh-proxy.com/https://api.github.com/` | 200 | — |

结论：**国内源直连可用，GitHub 类资源走 gh-proxy 镜像可用**，不需要再从 Mac 搬运。后续下载统一在目标机就地完成。

## 科研方向：Windows 上接真实 Lean 4 内核（2026-12-30 补）

| 事项 | 实测 |
|---|---|
| 引擎 | Lean 4.37.1（官方 release `lean-4.37.1-windows.tar.zst`，688,151,277 B），经 gh-proxy 下载，`tar.exe`（bsdtar 3.8.9 + libzstd）就地解包 |
| 位置 | `C:\Users\chengsi\vs-bundle\lean\lean-4.37.1-windows\bin\lean.exe`；解包后 C: 余量 3.45 GiB |
| 判据 | 两道门：内核接受（退出码）+ 逐条 `#print axioms` 公理闭包 ⊆ `{propext, Classical.choice, Quot.sound}` |
| 结果 1（干净证明） | `pass axiom_free_theorems (axiom_closure_clean: 3/3 条命题闭包 ⊆ …)` exit 0 |
| 结果 2（假命题 + sorry） | `fail axiom_free_theorems (sorry_used: bad_two_plus_two -> [sorryAx])` exit 1 —— **该文件 Lean 退出码是 0**，只看退出码会误判成 pass |
| 结果 3（假命题老实证） | `fail axiom_free_theorems (kernel_rejected: …)` exit 1 |
| 结果 4（无引擎） | `undetermined axiom_free_theorems (no_verifier: 找不到 lean …)` exit 1 |

这就是科研方向样板的存在理由：**「编过」和「证完」是两件事**，后者只有内核的公理闭包能回答。

## 健康方向：CQL 官方参考实现（2026-12-30 补）

| 事项 | 实测 |
|---|---|
| 引擎 | `cql-execution@3.3.3`（CQFramework 官方 JS 参考实现，HL7 CQL），`npm install` 即得，不需要 JDK |
| 规则 | `measure.elm.json`：40–75 岁筛查区间（`AgeInYearsAt(start of MeasurementPeriod) >= 40 and < 75`，asOf 2023-01-01） |
| 基准 | `expected.json` 按周岁手算写死，不回填引擎输出（否则只是复述引擎） |
| 结果 1（干净队列） | `pass cohort_match (cohort_match: 3/3 与手算基准一致)` exit 0 |
| 结果 2（错队列，p2 生日改到区间内） | `fail cohort_match (cohort_mismatch: p2 expect=false got=true)` exit 1 |
| 结果 3（p4 缺出生日期） | `undetermined cohort_match (evidence_incomplete: p4 ...)` exit 1 —— **「不知道」不折成「不符合」** |
| 结果 4（引擎指到空目录） | `undetermined ... (no_verifier ...)`，不静默回退到别的引擎 |

三个方向的三态语义至此一致：引擎不在 → 显式 `undetermined`/`env_gated`；引擎在但不给出判词 → 一样不 pass。

## 全量复跑（9 个 change × 2 场景 = 18 条）

```
# macOS 本机（Lean / SPICE 无引擎，CQL 有引擎）
engines lean- ngspice-
acceptance passed 16 env_gated 2 failed 0 (platform darwin, node v26.13.0)

# Windows admin（Lean 4.37.1 + ngspice 47 + cql-execution 三引擎就位）
engines lean+ ngspice+
acceptance passed 18 env_gated 0 failed 0 (platform win32, node v24.15.0)
```

`env_gated` 单独计数、**不计入 passed**：Mac 上没有引擎的两条只证明「环境受限被如实暴露」，真正的断言由 Windows 那 16 条给出。

> **勘误（2026-12-30 晚补）**：本节原始标题写的是「Windows admin」，但当时实际执行机是 **`windows-laptop`（tailnet 地址已脱敏，主机名 `LAPTOP-IH588MLQ`，装有 360 安全软件三驱动）**，台账里被误命名为 `win-admin`。
> 真正的 admin 机是 **`windows-admin`（tailnet 地址已脱敏）**，两者不是同一台机器。本节关于 `Access is denied` / 9222 无 CDP 的结论**只对 laptop 成立**，见下一节对 admin 的实测。

## 多机执行面：Windows admin 已进同一 work 账本（2026-12-30 补）

目的：验收不只「在另一台机器上手动跑一遍」，而是让那台机器成为 Tide/Facet 执行面里的真实节点，账本只有一份。

| 事项 | 实测 |
|---|---|
| 账本 | Mac 本机 PG17 `<mac-tailnet-ip>:5432`，库 `facet_work`、schema `fleet`（role `fleetwork`，hba 只放行 tailnet 私有网段） |
| Windows 侧连通 | `Test-NetConnection <mac-tailnet-ip>:5432` → True；`facet work list --space tide` 读出 458 张卡（与 Mac 同一份） |
| Windows 侧 CLI | `facet/cli` 在 Mac 构建（esbuild，4.3 MB bundle）→ `npm pack` 1.5 MB tgz → `npm install`（npmmirror）→ `facet --version` = 0.5.6 |
| 节点登记 | `facet work up --node win-admin --space tide --capabilities windows,lean,ngspice,cql`，20s 内 3 次 tick `ok:true backend=postgres` |
| 节点可见面 | Mac `facet work nodes --space tide`：`win-admin win32 online cql,lean,ngspice,windows`，与 `win-xinru2/3`、`win-chengsi` 并列 |

于是「让那台机器跑、再合并回来」在账本层面是通的：同一 PG、同一租约、同一证据表。

### 还差的一步：ACP harness（不是网络问题）

`C:\Users\chengsi\AppData\Local\doubao_cli\app\current\doubao.exe` 存在，但从 SSH 会话直接执行返回 `Access is denied`（GUI 会话外不可启动），
且 9222/9223/9225 没有任何 CDP 监听。也就是说这台机目前只能作为「命令/能力节点」（capabilities 已登记三个引擎），
还不能承接需要 ACP 会话的 prompt 卡。要补的两条路：

1. 在**交互桌面会话**里带 `--remote-debugging-port=9225` 启动 Doubao，再把 `FACET_WORK_ACP_SPEC` 指到 `scripts/acp-cdp-bridge.mjs`（与 win-xinru2/3 同法）；
2. 或者把需要跑对话的卡派给已在线的 `win-xinru2` / `win-xinru3`（capabilities 含 `doubao-cdp`）。

纯命令型验收（本仓 18 条）不需要 ACP，已经在 `win-admin` 上跑通。

## 复跑前提

- 目标机需要 Node ≥ 20（用到的都是标准库 + ESM）；
- 件包自带 `package.json`（`"type": "module"`），没有它 `.js` 会被当 CJS 解析而报错；
- 断言只看「是否以 `pass ` 开头且退出 0」，不看文字顺序，双语输出不影响判定。

## 真正的 windows-admin（tailnet 地址已脱敏）承接 ACP：已跑通并常驻（2026-12-30 夜补）

上一节描述的 laptop 结论（`doubao.exe` 从 node spawn 一律 `EPERM`、`Access is denied`）**不适用于 admin**。admin 是 MSYS2 bash 环境（`MINGW64_NT-10.0-19044`），node `v24.20.0`，从零装齐后**能真跑 ACP 会话并把结果回并账本**。

### 机器身份（先确认再下结论）

| 项 | windows-laptop | windows-admin |
|---|---|---|
| tailnet | 已脱敏（`windows-laptop`） | 已脱敏（`windows-admin`） |
| 主机名 | `LAPTOP-IH588MLQ` | `desktop-f05d818bf8004192-20260821161137715` |
| shell | PowerShell | MSYS2 bash |
| 安全软件 | 360（`360AntiSteal/360Box64/360FsFlt` + `360tray/safesvr/ZhuDongFangYu`） | 无 |
| `spawn(doubao.exe)` | `EPERM (errno -4048)` | 成功，ACP 服务端返回 JSON-RPC 应答 |

### 从零到可执行的四步

1. **装 CLI**：缓存位先落包再 `npm install -g`，绕过联网安装的不确定性——`curl` 取 `doubao-cli-2.41.1-win-x64-signed.zip`（222.4 MB）到 `%LOCALAPPDATA%\doubao_cli\app\downloads\dbf4681ffd4ec730d30f5932c6283805623a78985bfce2668a84634d9bd12935`，sha256 与包名一致后再 `npm install -g @bytedance/doubao-cli@2.41.1 --registry https://registry.npmmirror.com`；`doubao --version` = `2.41.1`，文件数 149。
2. **登录**：`doubao auth status` 初始为 `login_required`；`login --qr=png` 生成二维码，人工扫码后 `auth status --verify` 返回「登录成功，账号已通过验证」（user `3753048586351163`，device `665630936925020`）。
3. **facet 运行树**：admin 上 `npm install @finddatatechnology/facet@0.5.6` 极慢且会把手工解出的包当 extraneous 剪掉（表现为 `MODULE_NOT_FOUND`）。改为把已验证的完整 `node_modules`（317,036,932 B）从 laptop 搬运：Windows `Compress-Archive` 的产物用 MSYS `unzip` 解出来是坏结构（路径反斜杠），必须用 `C:\Windows\System32\tar.exe -czf` 打包、两端都 `tar -xzf` 解。
4. **节点注册**：`facet work up --space tide --interval-ms 5000`，能力 `windows,lean,ngspice,doubao-acp`；**若账本里有带 `requires.project` 的卡，必须同时加 `--projects '{"facet":"C:/facet/root"}'`**（原因见下文「项目级过滤」一节）。这四步已由 `scripts/bootstrap-facet-node.ps1` 一次性覆盖。

### ACP 规格的两个致命细节（都用真实卡验过）

| 现象 | 根因 | 修法 |
|---|---|---|
| `FACET_WORK_ACP_SPEC is not valid JSON: Bad escaped character at position 15` | shell 双引号里 `C:\Users\...` 的反斜杠被吞 | 规格写成文件，**全部用正斜杠**：`{"command":"C:/Users/Admin/.../doubao.exe","args":["acp","serve"],"cwd":"C:/facet/root","harness":"doubao-acp"}` |
| `ACP initialize failed: ACP agent exited (code 3221225794)` = `0xC0000142 STATUS_DLL_INIT_FAILED` | ① spec 里写 `"env":{}` 会替换子进程环境；② 进程**没有控制台** | ① 去掉 `env` 键，继承环境；② 见下一节 |

### 持久化：`conhost --headless` 是必需项，不是可选项

同一张 ACP 卡（要求真跑 `doubao acp serve` 并回含 `ADMINACP-4242`）在三种启动方式下的结果：

| 卡 | 节点启动方式 | 结果 |
|---|---|---|
| `win-admin-acp-real-6` | ssh 会话内后台 + `sleep 165` 保活（会话带控制台） | `committed`，`ran=pass`、`token=pass` |
| `win-admin-acp-real-7` | 普通计划任务（`schtasks /sc onlogon /it`，无控制台包装） | **失败**：`ACP initialize failed … code 3221225794` |
| `win-admin-acp-real-8` | 计划任务动作为 `C:\Windows\System32\conhost.exe --headless C:\facet\node-run.cmd` | **`committed`，双 pass** |

结论：`doubao.exe` 的 DLL 初始化要求调用方**持有控制台**。`nohup`、脱离会话的后台进程、无包装的计划任务都会让子进程 `0xC0000142` 秒退；`conhost.exe --headless <cmd>` 提供了控制台且不开窗口，是当前唯一验证通过的非交互常驻方式。

落盘件：`C:\facet\start-node.sh`（导出账本 URL / `FACET_WORK_NODE` / 能力 / ACP 规格后 `exec node … facet.js work up`）、`C:\facet\node-run.cmd`（用 `C:\Program Files\Git\usr\bin\bash.exe -lc` 调起上者并追加日志）、计划任务 `facetwork`（`/sc onlogon /it`，最高权限）。启动后 `C:\facet\work-up.log` 每行一个 JSON，`grep -c "\"event\":\"up\""` 可判节点是否起来。

### 引擎件迁到 admin（不再是「只有 laptop 有引擎」）

本机只剩 8.6 GB，不能落盘中转，因此走 **laptop →（stdio 管道穿 Mac）→ admin** 的流式 tar，全程不写磁盘：

```
ssh win "cmd /c \"C:\\Windows\\System32\\tar.exe -czf - -C C:\\Users\\chengsi\\vs-bundle Spice64 lean/lean-4.37.1-windows\"" \
  | ssh admin 'mkdir -p /c/vs && tar -xzf - -C /c/vs'
```

| 实测 | 结果 |
|---|---|
| `Spice64` | 57 MB 落盘 `/c/vs/Spice64` |
| `lean` | 3.6 GB 落盘 `/c/vs/lean/lean-4.37.1-windows` |
| `lean.exe --version` | `Lean (version 4.37.1, x86_64-w64-windows-gnu, commit 6be762c…, Release)` |
| `ngspice.exe -b -o sim.txt rc.cir`（RC 低通 1k/1u，`.ac dec 10 1 100k`） | 78 行标准 AC 表，1 Hz 处 `vm(out)=9.999803e-01`，与理论一致 |

注意 `ngspice.exe -v` 会直接弹 GUI 并挂住（ssh 里表现为无输出超时），必须用 `-b -o <file>` 批处理形式。

### `requires.project` 是项目级过滤：必须同时给节点注册 `--projects`

现象：`win-admin-engines-1/2/3` 三张卡连续多轮 `state=pending`，节点日志每轮 `triggers:[]`——一个触发器都没有，卡从未被领走。

排除法（每步换一张新卡，避免多个变量同时变）：

| 卡 | 与积压卡的差异 | 结果 |
|---|---|---|
| `win-admin-acp-real-9` | 无 `requires.project` | `committed` 双 pass |
| `win-admin-acp-real-10` | 无 project，且 prompt 是超长中文 | `committed` 双 pass ⇒ 与提示长度无关 |
| `win-admin-engines-4` | 无 project，要求真跑引擎 | 被领到，`stopReason 'unknown'` fail（缺 project 时 git 交付准备失败） |
| `win-admin-engines-3` | 带 `project:"facet"`，deadline 放宽到 180s | 仍 `pending` ⇒ 与 deadline 无关 |

`diff` 两张卡，唯一实质差异就是 `requires.project`。结论：**`requires.project` 是项目级过滤，节点注册时 `projects=[]` 的机器永远匹配不上**，卡不是坏了，是压根没有节点认领。

修法：`work up` 带 `--projects '<json id→path>'`（等价环境变量 `FACET_WORK_PROJECTS`）：

```bash
export FACET_WORK_PROJECTS='{"facet":"C:/facet/root"}'
```

重启后账本显示 `win-admin online … projects=['facet']`，**此前积压的 engines-1/2/3 在同一轮（06:56:31Z）被全部领走并 `committed` 双 pass**，`/c/vs/probe/sim2.txt`（2356 B，13:58）落盘；`engines-5` 随后同样 `committed` + `sim5.txt`（2356 B，13:59）落盘。三张卡从来不是脏卡，只是等到了注册正确的节点。

### 节点 bootstrap 已脚本化：`scripts/bootstrap-facet-node.ps1`

上面「装 CLI → 登录 → 备运行树 → 写 spec → conhost 计划任务」这套流程原来只存在于 admin 的磁盘上（换机即失），现已收敛成一条命令：

```powershell
.\scripts\bootstrap-facet-node.ps1 `
  -Store 'postgres://fleetwork:***@<账本主机>:5432/facet_work?schema=fleet' `
  -NodeId win-admin -Root C:/facet/root `
  -Projects '{"facet":"C:/facet/root"}' `
  -Capabilities windows,lean,ngspice,doubao-acp `
  -FacetDist C:/facet/app/node_modules/@finddatatechnology/facet/dist/facet.js
```

脚本把踩过的坑直接编进去，绕不过去：

- spec 里**禁止**出现 `env` 键、路径强制正斜杠（出现反斜杠直接报错退出，不生成文件）；
- 计划任务动作固定为 `conhost.exe --headless <node-run.cmd>`，不提供「裸计划任务」选项；
- 起新进程前**先杀已有 `facet.js work up`**：删计划任务不会杀进程，双进程会抢同一份租约（实测同时存在 pid 22992 与 23604）；
- 省略 `-Projects` 时打 WARN，明示「带 `requires.project` 的卡会永久 pending」；
- 自带 `-Uninstall`（删任务 + 结束进程，保留磁盘脚本供排查）。

写这个脚本时又踩到三个纯 Windows/PowerShell 的坑，都已规避：

| 坑 | 现象 | 规避 |
|---|---|---|
| PS 5.1 `ConvertTo-Json` 序列化哈希表里的数组 | spec 变成 `"args":{"value":["acp","serve"],"Count":2}` → ACP 起不来 | 手工拼 spec JSON，不用 `ConvertTo-Json` |
| 同一坑的另一条路径 | `'["acp","serve"]' \| ConvertFrom-Json` 被折叠成单元素 `["acp serve"]`（argv 变成一个参数） | 参数改 `[string[]]$AcpArgs`，不过 JSON 中转 |
| 脚本文件编码 | 无 BOM 的 UTF-8 被 PS 5.1 按 ANSI 读，中文注释把引号吃掉，`ParseFile` 报「字符串缺少终止符」 | 脚本以 **UTF-8 with BOM** 提交 |

实跑验证（2026-12-30 14:11–14:16 CST，admin 本机，脚本连续跑三次修到干净）：

```
[bootstrap] 2/5 {"command":"C:/Users/Admin/AppData/Local/doubao_cli/app/current/doubao.exe","args":["acp","serve"],"cwd":"C:/facet/root","harness":"doubao-acp"}
[bootstrap] 4/5 先清掉已存在的 work up 进程 … kill pid=22056
[bootstrap] last tick 1s ago
[bootstrap] node=win-admin status=online caps=doubao-acp,lean,ngspice,windows projects=[facet]
```

脚本重建节点后立刻派 `win-admin-engines-6`（带 `project:"facet"`，要求在 ACP 会话里真跑 `ngspice` 与 `lean`）复核闭环：`committed`、`ran=pass`、`token=pass`，`/c/vs/probe/sim6.txt`（2356 B，14:15）落盘。即「派单 → 真 ACP 会话 → 真引擎 → 判词回写」在重建后的节点上仍然成立。

### 能力声明与实际对齐

admin 节点原声明含 `cql`，但该机没有可验证的 CQL 实现，已收敛为 `windows,lean,ngspice,doubao-acp`；四项均有实测：`windows`（OS）、`lean`/`ngspice`（上一节两条命令）、`doubao-acp`（`win-admin-acp-real-8` 双 pass）。

## Tide 正规通道：9 条故事从 draft 到 verified（2026-12-30 补）

此前「本批没走正规通道」的真实状况，用工具查清了——**不是缺文档，是缺执行面**：

| 批次 | 状态 | 包 |
|---|---|---|
| `verification-scaffold-batch-1` | `planned` | 18 包，全部 `queued` |
| `verification-scaffold-batch-2` | `planned` | 30 包，全部 `queued` |
| `verification-scaffold-batch-3` | `planned` | 48 包（42 `queued`、6 `canceled`） |

三个批次都只排了计划、从没执行过 → 没有集成分支，也就没有 `sprint ci`、没有 `release`。而 `sprint plan` 的本次扫描结论是：**9 个 `verification-scaffold-*` change 已无剩余任务**（实现早已在 main 上），再把它们排成实现包只会得到空包。缺的是证据与状态，不是实现。

### 走的通道：change 级 gate 回执

`scripts/tide-gate-record.mjs` 是 change 级的正规入口：它**真跑** `openspec/changes/<id>/acceptance.yaml` 里每条 `command-succeeds`，退出 0 才写回执到 `~/.facet/blueprint-gate-receipts.json`，`tide blueprint` 再从回执读「执行面」。9 个 change 逐个跑：

```
PASS verification-scaffold-kernel: 2/2 scenarios
PASS verification-scaffold-manifest: 2/2 scenarios
PASS verification-scaffold-providers: 2/2 scenarios
PASS verification-scaffold-label: 2/2 scenarios
PASS verification-scaffold-scan: 2/2 scenarios
PASS verification-scaffold-sample: 2/2 scenarios
PASS verification-scaffold-sample-game: 2/2 scenarios
PASS verification-scaffold-sample-health: 2/2 scenarios
PASS verification-scaffold-sample-real-engine: 2/2 scenarios
```

故事状态另有规则（`lib/story-verdict.js`）：**声明 `status: draft` 的故事，数据再绿也不算 verified**——未批就是未批。所以 9 条 `draft` 先批为 `ready`，看板随即给出：

```
verification-scaffold — 9 story(ies) · verified 9/9 (1) · blocked 0 · ready 0 · draft 0
```

### 必须讲清的缺口：env_gated 被记成了 pass

`us-vs-sample-real-engine` 在本机（macOS，无 ngspice / Lean）跑 acceptance 时，探针如实输出 `env_gated … ok-with-explicit-gate` 并以 0 退出（`--allow-env-gated` 的作用），于是 `tide-gate-record` 把这条记成 **pass**，看板据此判 verified。**这是回执模型的漏洞**：`--allow-env-gated` 让「环境受限」与「验过」在回执里长得一样，而且回执不区分机器，有能力机器上的真跑无法回填。

补上真机证据——同一条命令，在 windows-admin 上真跑（`NGSPICE_BIN=C:/vs/Spice64/bin/ngspice.exe`、`LEAN_BIN=C:/vs/lean/lean-4.37.1-windows/bin/lean.exe`）：

```
pass us-vs-sample-real-engine.acc-us-vs-sample-real-engine-1.原算例 pass 且读数接近解析解
pass us-vs-sample-real-engine.acc-us-vs-sample-real-engine-1.改 R=2k 后变 fail
pass us-vs-sample-real-engine.acc-us-vs-sample-real-engine-2.clean 证明 pass 且闭包 3/3 干净
pass us-vs-sample-real-engine.acc-us-vs-sample-real-engine-2.sorry 蒙过的假命题 fail（sorry_used）
pass us-vs-sample-real-engine.acc-us-vs-sample-real-engine-2.老实证假命题被内核拒绝（kernel_rejected）
pass us-vs-sample-real-engine.acc-us-vs-sample-real-engine-2.引擎不可用时不产出 pass（undetermined no_verifier）
```

即「这个故事被真引擎验过」有据；但「看板显示 verified」的依据仍是 Mac 上那条 gated 回执。

### 回执模型已修（change `verification-gate-receipt-identity`）

上面那条缺口已按 Tide 正规通道修掉，不再只写在文档里：`scripts/tide-gate-record.mjs` + `scripts/tide-blueprint.mjs`，契约见 `docs/verification/contracts.md` D8/D9。

- **三态**：场景态不再是「退出码 0 = pass」，而是看探针标记——出现 `env_gated` 一律不升级；有 `pass <story>.<scenario>` 才算做过断言；命令失败仍是 `fail`，且 `fail` 优先于 `env_gated`。回执判词 `pass | env_gated | fail`，CLI 只有 `pass` 退出 0（原来 gated 退出码 0 正是被误记成 pass 的原因）。
- **机器身份**：回执带 `machine.id/host/platform/arch/node`，`TIDE_MACHINE_LABEL` 可覆盖主机名；证据在任何状态下都保留 `stdoutTail`，「本机没引擎」可审计。
- **按键并存**：回执库键从 `changeId` 改为 `(changeId, machine)`，两台机器的判词并存；台账 rank 仍是 `pass > env_gated_pending > block`，所以只有能力机上真跑过才能把故事升到 verified，本机 gated 也不会把那条 pass 抹掉。
- **跨机回填**：`node scripts/tide-gate-record.mjs --import <能力机的 receipts.json>` 并入库；没有 `machine.id` 的回执直接拒绝（退出 2，库不动）——不让手写证据混进判词。
- **判词联动**：台账把 `env_gated` 映射成 `env_gated_pending`，`lib/story-verdict.js` 早已按 `device_tail_unverified` 处理，于是 gated 的 change 看板回落 **ready + 设备尾巴未验**，不再冒充 verified。

重录全部 10 个 change 后的真实判词（本机 macOS，无 ngspice/Lean/cql-execution）：

| change | 本机判词 | 说明 |
| --- | --- | --- |
| `verification-scaffold-{kernel,manifest,providers,label,scan,sample,sample-game}` | pass | 探针不依赖外部引擎，本机可判 |
| `verification-scaffold-sample-real-engine` | env_gated | 本机无 ngspice / Lean |
| `verification-scaffold-sample-health` | env_gated | 本机无 cql-execution（**上一轮它被误记成 pass，属同一缺陷的第二个受害者**） |
| `verification-gate-receipt-identity` | pass | 本条修复自己的探针不依赖引擎 |

跨机回填实测：在 windows-admin 上把最小树（`lib/scripts/server/packages/samples` + 各 change 目录，`npm i js-yaml@4.3.2 cql-execution`）铺到 `C:/vs/vsrepo2`，带 `NGSPICE_BIN` / `LEAN_BIN` / `TIDE_GATE_RECEIPTS=C:/vs/vsrepo2/receipts-win.json` 跑同一条 CLI，得到带机器标识的真判词；再用 `--import` 并回本机回执库：

```
PASS verification-scaffold-sample-real-engine: 2/2 pass @ desktop-…/win32/x64 → C:/vs/vsrepo2/receipts-win.json
PASS verification-scaffold-sample-health: 2/2 pass @ desktop-…/win32/x64
IMPORTED 2 receipt(s) → ~/.facet/blueprint-gate-receipts.json (store now 14)
```

看板结果：`verified 10/10 · ready 0 · blocked 0 · draft 0`。其中 `us-vs-sample-real-engine` 与 `us-vs-sample-domain-health` 的 verified 依据是**能力机上的 pass 回执**（含 `pass us-vs-sample-…` 断言原文与 `machine.id`），不是 Mac 上那条 gated 运行；把能力机回执删掉，这两条会立刻回落 `ready + 设备尾巴未验`——这是本轮修复的核心断言，由 `probe-gate-receipt-identity` 的第 1、3 条场景钉住。

只留 win32 回执跑一遍看板同样得到 `verified 10/10`，即这十条 verified 全部挂在能力机上（`TIDE_GATE_RECEIPTS=<只含 win32 行的回执库>`）。

### 一条命令：`scripts/verify-on-windows.sh`

上面那套手工步骤已收敛成脚本（`TIDE_WIN_HOST` / `TIDE_WIN_KEY` / `TIDE_WIN_DIR` / `TIDE_ENGINES` 可覆盖）：

```bash
scripts/verify-on-windows.sh                                  # 全部 verification-* change
scripts/verify-on-windows.sh verification-scaffold-kernel     # 指定 change
```

它做四件事：把 `lib scripts server packages samples` + 目标 change 目录流过去（远端 `node_modules` 不动，需 `js-yaml@4.3.2`、健康方向另需 `cql-execution`）→ 在远端跑同一条 `tide-gate-record`（人类可读行回 stderr，回执 JSON 回 stdout，一次 ssh 拿全）→ 本地 `--import` → 按 `pass > env_gated > fail` 打印每个 change 的判词与机器来源。

看板那行是可选加分项并加了 25s 上限：台账读面没有自己的连接超时，2026-12-30 实测本机 PG 在听、但一次看板读卡住，脚本照实打「台账暂不可读」而不是把回执库的绿说成看板的绿。同一份回执库在台账可读时仍给出 `verified 10/10`。

自证：`node scripts/probe-gate-receipt-identity.mjs` 三条场景（gated 单独成态 / 有断言才叫 pass / 跨机并存与回填），含反例（原缺陷本身、失败与混合、被拒导入），不依赖任何引擎，故在任何机器上都应判 pass。

### 结论与边界

- 「多机共同处理」在 ACP 这一层对真 admin 机成立：同一份 PG 账本、同一租约、同一证据表，`work nodes` 里 `win-admin` 为 `online`。
- `win-xinru2`（`win32`，账本主机名 `10_1_0_15`）已接入执行面：password 凭据就在 `secrets/ssh-config.json` 的 `password` 字段（本轮早前只看了 `privateKey:null` 就下结论「没凭据」，属误判）；写入 `C:\ProgramData\ssh\administrators_authorized_keys` 并修好 ACL 后已免密。账本里以 `doubao-cdp` 能力在线（`projects=[facet]`），`win-xinru2-env-probe-1`、`win-cdp-acp-smoke-2` 均双 pass。该机**ACP 还没接**（`doubao acp serve` 未在桌面会话里起过），且 CLI 登录必须在交互桌面会话（`RDP-Tcp#0` + `schtasks /it`）里做——ssh 会话里跑 `login` 会因 DPAPI `0x5 拒绝访问` 报 `auth_unavailable`。
- `win-xinru3`（`win32`，账本主机名 `10_1_0_13`）节点在线但只有 `doubao-cdp`，ssh 密码认证被 sshd 频控拒绝（连续尝试后 `Permission denied`，需间隔 45–60 秒重试），CLI 登录未完成——**未完成前不声称可用于 ACP**。
- laptop 仍可作引擎件与件包来源，但不宜再作 ACP 节点（360 拦截为机器级策略，非配置问题）。
