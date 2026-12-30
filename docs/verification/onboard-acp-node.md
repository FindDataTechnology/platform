# 把一台 Windows 机器接成 doubao-acp 执行节点

多机执行面要真能用，前提是每台机器都作为一个节点挂在同一个 PG work 账本上、带 `doubao-acp` 能力、并且**真的有心跳**。此前这套动作是"一台机器一遍手工流程"，每接一台都要重踩同一批坑。现在收敛成一条命令：

```bash
# 只预检，不动机器（CLI 是否真装了、是否真登录、有没有 bash、台账现状）
scripts/onboard-acp-node.sh check xinru2-win

# 完整接入：预检 → 停同机旧节点 → 下发 bootstrap → 注册 → 台账验收
SSH_IDENTITY=~/.ssh/windows-admin-control \
  scripts/onboard-acp-node.sh onboard xinru3-win --node-id win-xinru3 --root C:/facet/root
```

## 验收口径（不看"台账里有这个 nodeId"）

`onboard` 的最后一步要求同一时刻满足三条，否则判失败：

1. `status == online`
2. `capabilities` 里含 `doubao-acp`
3. `heartbeatAt` 距现在 ≤ 45s（新鲜心跳；节点 tick 是 30s，阈值放宽到 90s 会把"刚停摆、还没到 staleAfter"的机器判成绿）

第 3 条是必须的：节点进程死掉后，账本里的节点记录还会留着一段时间（`staleAfter` 180s），只看"有这个 nodeId"会把残留心跳当成成功——这个误判在本脚本自测时真实出现过两次：一次是 bootstrap 启动失败、节点进程没起来；一次是计划任务处于 Disabled、bootstrap 注册了但没启用，节点起来就死。两次脚本都先报了 PASS，所以验收口径才收紧成"心跳必须是新的"。

## 三个已知坑（已写进脚本，不用再踩）

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 远端 PowerShell 输出断在第一条外部命令 | `powershell -` 从 stdin 流式读脚本，脚本里调外部 exe 时子进程继承并吞掉还没读的脚本 | 改用 `-EncodedCommand`（UTF-16LE base64）下发 |
| `ok` 匹配不上、空字符串被判非空 | Windows 侧输出是 CRLF | 解析前剥 `\r` |
| `Permission denied (publickey,password...)` | 重装过的机器 ssh config 里没有 IdentityFile，`BatchMode` 下不尝试密码 | `SSH_IDENTITY=<私钥>` 显式指定，并加 `IdentitiesOnly=yes` |
| 真正的 `facetwork` 被禁用、新任务名变成 `__TASK__` | bootstrap 参数是占位符拼的，替换漏做 | 占位符在本地替换后再下发；注册后显式 `Enable-/Start-ScheduledTask` |
| `TARGET（只读）: unbound variable` | bash 把紧跟变量名的中文字节吃进变量名 | 中文/全角字符前一律写 `${VAR}` |

另外两条与脚本无关但接机器时必须记住：桌面版豆包登录 **不等于** CLI 登录（登录态 DPAPI 绑定机器/用户，拷目录带不过来，必须在目标机 RDP 会话里 `doubao login --qr=png`）；机器没有 Git Bash 也不影响，`bootstrap-facet-node.ps1` 会生成纯 cmd 启动器。

## 实测（2026-12-31）

- `check xinru2-win`：全绿（CLI `doubao 2.41.1` 已登录、无 bash 仅 WARN）。
- `onboard xinru3-win`：`BOOTSTRAP_EXIT=0`、`ENABLED_TASK=facetwork`、`STARTED_TASK=facetwork`、`NODE_PROC=9280`，验收 `win-xinru3 online，心跳 4s 前，能力含 doubao-acp`。
- 45s 后复查心跳仍新鲜：`win-admin` 4s、`win-xinru2-acp` 19s、`win-xinru3` 24s，三台 ACP 节点均 online。

## 启动器钉住交付开关（2026-12-31 二次加固）

**问题**：`FACET_WORK_GIT_DELIVERY` 是节点进程从机器/用户级环境变量继承来的。xinru2 上残留着旧 cdp 时代留下的 `=1`，
xinru2 的启动器恰好写了 `set "FACET_WORK_GIT_DELIVERY=0"`，所以没事；xinru3 与 win-admin 的启动器没有这行，
于是每张卡在起 harness 之前就去 `git fetch origin main`，而项目目录只是 bootstrap 就地 `git init` 的（没有 remote）
→ `GIT_FETCH_FAILED`，卡判 `agent_failed`，ACP 根本没机会启动。卡级 `input.gitDelivery:false` 能绕，但那是每张卡都要记得写。

**修法**：`bootstrap-facet-node.ps1` 新增 `-GitDelivery`（默认 `'0'`）/`-GitRemote`/`-GitBaseRef`，
**两种启动器（bash 与纯 cmd）里都显式写 `FACET_WORK_GIT_DELIVERY`**；`-GitDelivery 1` 时若目标目录没有该 remote
提前 `Warn`（打开交付必然 fetch 失败）。`onboard-acp-node.sh` 注册后断言启动器文件里能 grep 到
`FACET_WORK_GIT_DELIVERY`，并且 `BOOTSTRAP_EXIT=0`，否则判 `bad`。

这一轮接 xinru3 / win-admin 时同时修掉的、都在 onboard 脚本里（每条都是踩到后才发现的）：

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 下发 bootstrap「成功」但远端还是旧文件 | 19.8KB 的 .ps1 base64 进 `-EncodedCommand` ≈ 60KB，sshd 回 `exec request failed on channel 0` 静默失败 | 改 `scp` 上传并核对远端字节数 |
| `CommandNotFoundException` | `run-bootstrap.ps1` 里写 `& '-NoProfile' ...`，漏了 `powershell` 可执行名 | 补 `powershell` |
| `-Projects 不是合法 JSON` | PS 5.1 调原生命令会把参数里的双引号剥掉：`{"facet":"..."}` → `{facet:...}` | `run-bootstrap.ps1` 写成**字面量**脚本，PowerShell 自己解析单引号字符串 |
| 找不到 facet dist（xinru3） | bootstrap 默认 `C:/facet/app/...`，xinru3 装在 `C:/facet/facet-app/...` | 三个候选路径里自动探测，找到就传 `-FacetDist` |
| 参数改了但行为没变（假绿） | 计划任务已在 Running 时 `Start-ScheduledTask` 是空操作，旧进程带旧环境继续跑 | `stop_legacy` 停本任务并杀 `facet.js ... work up` 的 node 进程 |
| `store 必填` 报错 | onboard 的 store 默认值已改成环境变量 `FACET_WORK_STORE_URL` | 运行时显式给 `FACET_WORK_STORE_URL=postgres://…/facet_work?schema=fleet` |

**复验（真卡）**：

- 修好后 `onboard xinru3-win`（`LAUNCHER=start-node.cmd GITDELIVERY=True`、`NODE_PROC=6992`）与
  `onboard Admin@<tailnet-win-admin> --node-id win-admin --root C:/facet/root --task-name facetwork`
  （`LAUNCHER=start-node.sh GITDELIVERY=True`、`NODE_PROC=23656`）均全绿。
- 在 xinru3 下发 `win-xinru3-gitdelivery-default-1`（**不带** `gitDelivery:false`，`requires.node=win-xinru3`、
  `requires.project=facet`、`capabilities:["doubao-acp"]`）→ `state=committed`、verdict pass
  （settlement seq 2020 `reason=one_shot`）——钉住生效，默认交付开关不再让卡在 ACP 前死。
- 环境钉住探针 `node scripts/probe-facet-work-node-env-pinning.mjs`：S1/S2/S3 三条全 pass（临时 git 仓库，
  不联网、不需要 PowerShell）。

## 第三轮加固：停旧节点不再误伤同机旧 cdp 节点，并重接 win-xinru2-acp

**问题**：`stop_legacy` 原来把「任务名匹配 `facet` 且不是目标任务」的任务一律停掉+禁用。
xinru2 上同时跑着目标 `facetwork-xinru2`（work 节点，action → `node-run.cmd` → `start-node.cmd`）
和旧 cdp 时代的 `FacetWorkNode`（action → `C:\facet\fleet-node.cmd`，跑 `facet.js fleet node up`）。
后者还在给另一个账本当 cdp 节点（`win-xinru2`，capability `doubao-cdp`），一律停掉就是误伤——
所以在此之前 `win-xinru2-acp` 一直没敢用 onboard 重跑。

**修法**：先判任务类型再决定停不停。判据（`Get-TaskKind`）：把任务 action 的 `Execute + Arguments`
拼起来，命中 `work up` → `work`；否则从里面抓出 `.cmd/.bat/.ps1/.sh` 路径，读文件内容（再跟一层子脚本，
例如 `node-run.cmd` → `start-node.cmd`），命中 `work\s+up` → `work`，命中 `fleet-node|fleet node up` → `fleet`，
其余 `unknown`。只有 `work` 才 `Stop-/Disable-ScheduledTask`，其余只打印 `KEEP_TASK <名> (<类型>，不是 work 节点，不碰)`。
本节点旧进程仍会杀（只匹配 `facet.js` + `work up`，不碰 `fleet node up`）。

**重接 win-xinru2-acp（全绿）**：

```bash
FACET_WORK_STORE_URL='postgres://…/facet_work?schema=fleet' \
  scripts/onboard-acp-node.sh onboard xinru2-win --node-id win-xinru2-acp \
    --root C:/facet/root-acp --project-root C:/facet/root-acp \
    --capabilities windows,doubao-acp,xinru2 --task-name facetwork-xinru2
# ssh 别名 xinru2-win 用默认密钥，不传 SSH_IDENTITY
```

输出：`KEEP_TASK FacetWorkNode (fleet…)`、`PASS bootstrap 已传：19798 字节`、`BOOTSTRAP_EXIT=0`、
`LAUNCHER=start-node.cmd GITDELIVERY=True`、`NODE_PROC=6500`、`PASS win-xinru2-acp online，心跳 25s 前，能力含 doubao-acp`。

复查（同一时刻）：旧 cdp 节点未受影响——`FacetWorkNode Running`、`fleet node up` pid 2560、`fleet-runner` pid 3008 仍在，
台账 `win-xinru2 online（doubao-cdp,windows，心跳 14s）`；新 ACP 节点 `win-xinru2-acp online（doubao-acp,windows,xinru2，心跳 9s）`。
真卡 `win-xinru2-acp-reonboard-20261231`（`requires.node=win-xinru2-acp`、`requires.project=facet`、**不带** `gitDelivery:false`）
→ `committed`、verdict pass，输出 hostname `10_1_0_15`。

> 踩一次 `work declare` 的坑：卡 id 已存在时 `declare` 仍返回 `"ok":true`，但不覆盖旧卡——
> 会读到一张历史上早已 `predicate_failed` 的旧卡（第一次拿 `win-xinru2-acp-smoke-1/2` 复验就被这个骗了，
> 显示 `GIT_FETCH_FAILED` 其实是 17:03 那次旧失败）。真卡复验前先 `work show` 看 `createdAt` 是不是刚刚。
