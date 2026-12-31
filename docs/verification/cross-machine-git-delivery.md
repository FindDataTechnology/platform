# 跨机「节点改代码 → 交给中央合并」端到端验收（win-xinru3 → Mac）

多机执行面要真能「一起做项目」，光有节点在线不够：节点跑完的改动得**作为 git 提交回到共享
origin**，中央（Mac）再把它合并回主线。之前为了让卡不在 ACP 之前死于 `GIT_FETCH_FAILED`，
启动器把 `FACET_WORK_GIT_DELIVERY` 钉成了 `0`——那等于把交付这条路直接关掉。
这份记录把「打开交付 → 节点提交并推送 → 中央合并并推回 main」整条链在真机上走了一遍。

## 结论

| 步骤 | 事实 |
| --- | --- |
| 节点 | `win-xinru3`（账号有额度），启动器 `FACET_WORK_GIT_DELIVERY=1` / `FACET_WORK_GIT_REMOTE=origin` / `FACET_WORK_GIT_BASE_REF=main`，`FACET_WORK_PROJECTS={"facet":"C:/facet/ws/facet"}`（带 origin 的克隆，不是就地 init 的空仓） |
| 共享 origin | `http://<tailnet-mac>:19418/fleet-sandbox.git`（`C:/facet/ws/facet` 的 `origin`，节点与 Mac 都可达） |
| 真卡 | `xinru3-delivery-20261231`（钉 `win-xinru3`、`requires.project=facet`、`doubao-acp`，不带 `gitDelivery:false`）→ `state=committed`、verdict pass、`runs=1` |
| 节点交付 | origin 上出现 `refs/heads/facet-work/xinru3-delivery-20261231` = `1df8a6a`，提交 `facet-work(win-xinru3): deliver xinru3-delivery-20261231`，作者 `Facet Work Node <facet-work@local>`，改动 `src/math.mjs (+4)`、`test/math.test.mjs (+6/-1)` |
| 中央合并 | 在 Mac 的克隆上 `integrateGitDelivery({repoRoot, taskId, remoteUrl})` → `ok:true, integrated:true, mergeSha:2c87579…`；`origin/main` 被推回 `2c87579` |
| 合并后自检 | `node --test` 5 passed / 0 failed（含 ACP 新加的 `add(2,3)===5`） |

时间线（UTC）：卡 `createdAt 18:32:06` → `working` 18:32:34 → `committed` 18:32:27（run 结束即结算）。
交付分支提交时间 02:33:15 +0800，合并提交 `2c87579 facet delivery: xinru3-delivery-20261231`。

## 怎么做的

```bash
# 1) 用 onboard 把 xinru3 重新接成「交付打开」的节点，项目目录指向带 origin 的克隆
SSH_IDENTITY=~/.ssh/windows-admin-control FACET_WORK_STORE_URL='postgres://…/facet_work?schema=fleet' \
  scripts/onboard-acp-node.sh onboard xinru3-win --node-id win-xinru3 \
    --root C:/facet/root --project-root C:/facet/ws/facet \
    --git-delivery 1 --git-remote origin --git-base-ref main
# 全绿：BOOTSTRAP_EXIT=0、LAUNCHER=start-node.cmd GITDELIVERY=True GITDELIVERY_VAL=1、NODE_PROC=6404、online 心跳 25s

# 2) 下发交付真卡（内容：src/math.mjs 加 add(a,b)；test/math.test.mjs 加断言；跑 node --test）
node facet/cli/dist/facet.js work declare --space tide --card /tmp/xinru3-delivery-20261231.json
# 轮询 work show → committed / verdict pass

# 3) 看 origin 上的交付分支
git ls-remote http://<tailnet-mac>:19418/fleet-sandbox.git | grep xinru3-delivery-20261231
# 1df8a6ac…  refs/heads/facet-work/xinru3-delivery-20261231

# 4) 中央合并（Mac 上的共享 origin 克隆）
git clone http://<tailnet-mac>:19418/fleet-sandbox.git /tmp/fleet-sandbox-central
node --input-type=module -e '
import { integrateGitDelivery } from "./lib/facet-work-git-delivery.js";
console.log(integrateGitDelivery({ repoRoot: "/tmp/fleet-sandbox-central",
  taskId: "xinru3-delivery-20261231",
  remoteUrl: "http://<tailnet-mac>:19418/fleet-sandbox.git" }));'
# → ok:true integrated:true mergeSha:2c875798… branch:facet-work/xinru3-delivery-20261231

# 5) 验收：git log / node --test
git -C /tmp/fleet-sandbox-central log --oneline -3   # 2c87579 ← 1df8a6a ← ac9869b
git ls-remote http://<tailnet-mac>:19418/fleet-sandbox.git refs/heads/main   # 2c87579…
(cd /tmp/fleet-sandbox-central && node --test)        # tests 5 / pass 5 / fail 0
```

## 第二轮：下一轮从「合并后的 main」起步（推回生效）

同一台 `win-xinru3` 再发 `xinru3-delivery-round2-20261231`（要求新增 `subtract` 并保留已有函数）：

- 节点交付 `df40dae`，**父提交是 `2c87579`**（上一轮推回的合并提交）→ `git show df40dae:src/math.mjs`
  里 `multiply / add / subtract` 三个函数都在，说明 `prepareGitDeliveryWorkspace` 确实 reset 到了合并后的 main，
  不是从旧基线重来。
- 中央用**修复后**的 `integrateGitDelivery` 合并 → `mergeSha:4e52760…`、`files:["src/math.mjs","test/math.test.mjs"]`
  （修复前这里是 `[]`）；`origin/main` 推到 `4e52760`，`node --test` 6 passed / 0 failed。

## 第三、四轮：第二台机器加入交付 + 两机并行改同一个项目

`win-xinru2-acp` 的项目目录 `C:/facet/ws/facet` 本来就是同一个共享 origin 的克隆（`git remote -v` 有 origin，
HEAD 停在旧的 `ac9869b`，prepare 时会 reset 到 `origin/main`）。用它重接并打开交付：

```bash
scripts/onboard-acp-node.sh onboard xinru2-win --node-id win-xinru2-acp \
  --root C:/facet/root-acp --project-root C:/facet/ws/facet \
  --capabilities windows,doubao-acp,xinru2 --task-name facetwork-xinru2 \
  --git-delivery 1 --git-remote origin --git-base-ref main
# 全绿：KEEP_TASK FacetWorkNode (fleet)、STOP_NODE 6500、BOOTSTRAP_EXIT=0、LAUNCHER=start-node.cmd GITDELIVERY=True GITDELIVERY_VAL=1、NODE_PROC=15268
# 复查：facetwork-xinru2 Running、FacetWorkNode Running（旧 cdp 节点未受影响）
```

> 第一次跑时 ssh 在读 stop_legacy 输出时被对端 reset（`Connection reset by 134.175.147.84 port 22`），
> register 段的输出缺了 `BOOTSTRAP_EXIT=`/`GITDELIVERY_VAL=` → onboard 直接判红（没有把「半途断线」当成功）；
> 重跑一次即全绿。断线重试是对网络抖动的正常处理，断言把伪成功拦住了。

**第四轮：同一时刻、两台机器、同一个仓库各干一块**（两个分支都基于 `c015472`，文件互不相交）

| 卡 | 节点 | 交付提交 | 改动 | 中央合并 | files |
| --- | --- | --- | --- | --- | --- |
| `xinru3-parallel-20261231` | win-xinru3 | `cfe8c4a` | `src/format.mjs` + `test/format.test.mjs`（新增 `formatList`） | `b953729` | `["src/format.mjs","test/format.test.mjs"]` |
| `xinru2-parallel-20261231` | win-xinru2-acp | `6207850` | `src/string.mjs` + `test/string.test.mjs`（保留 `shout`，新增 `repeat`） | `e39c0c0` | `["src/string.mjs","test/string.test.mjs"]` |

- 两张卡同时在跑：02:52:51–02:53:28 双方都处于 `working`，02:53:28 xinru2 先 `committed`、02:53:40 xinru3 也 `committed`，verdict 都 pass。
- 中央依次调用 `integrateGitDelivery`：第一张合并出 `b953729` 并推回 main；第二张的基线还是旧的 `c015472`，
  合到已前进的 main 上无冲突，出 `e39c0c0` 再推回。`git log --graph` 能看到两条从 `c015472` 分出去的交付线分别被 merge。
- 最终 `origin/main = e39c0c0`，`node --test` **10 passed / 0 failed**（把两台的改动都合进来了）。

## 这一轮修掉的两个真缺陷

### 1. `integrateGitDelivery` 回的 `files` 恒为 `[]`

合并是 `merge --no-ff` 生成的合并提交，而 `diff-tree --no-commit-id --name-only -r HEAD`
对合并提交默认不输出（要 `-m` 才有）。所以中央侧虽然 `integrated:true`，但「交付进来哪些文件」
永远是空清单——审计/回执上看着像什么都没改。

修法：拿到 `mergeSha` 后按第一父求差 `git diff --name-only <mergeSha>^1 <mergeSha>`。
单测 `test/facet-work-git-delivery.test.mjs` 的集成场景补上 `assert.deepEqual(integrated.files, ["impl.txt"])`，
`node --test test/facet-work-git-delivery.test.mjs` 6/6 pass。

（对照：修复前对真卡的调用回的就是 `"files": []`，而 `git show --stat 1df8a6a` 明明白白是两个文件。）

### 2. `bootstrap-facet-node.ps1` 在 `-GitDelivery 1` 下自杀

上一轮加的「打开交付但目录没有 remote 就提前告警」写成了 `& git remote get-url … 2>&1`，
没包在 `$ErrorActionPreference='Continue'` 里。xinru3 的 `-Root`（`C:/facet/root`）没有 origin，
git 往 stderr 写 `error: No such remote 'origin'`，PowerShell 5.1 在 `Stop` 下把它当终止错误：
**bootstrap 停在 1/5、退出码 1，启动器根本没重写**——而脚本尾部仍 `Start-ScheduledTask`，
节点用旧启动器起来，验收还显示 online（典型的假绿，靠 onboard 里两条断言 `GITDELIVERY_VAL=1`
和 `BOOTSTRAP_EXIT=0` 拦住了）。

修法：整段 git 探测包在 `try { … } finally { $ErrorActionPreference = $savedEap2 }` 里（同文件里
git 初始化的那段本来就这么做，只是告警段漏了）。

## onboard 本次新增参数与一处脚本坑

- `onboard-acp-node.sh` 新增 `--git-delivery 0|1`、`--git-remote <name>`、`--git-base-ref <ref>`，
  透传给 bootstrap 的 `-GitDelivery/-GitRemote/-GitBaseRef`；注册后断言启动器里
  `FACET_WORK_GIT_DELIVERY` 的值等于期望值（新输出字段 `GITDELIVERY_VAL=`），不再只看「有没有这个变量」。
- 断言用的文件要 `LC_ALL=C tr -d '\r'`：目标机输出里混着 GBK 字节（中文 bootstrap 日志），
  在 `en_US.UTF-8` 下 `tr` 直接 `Illegal byte sequence`，把断言输入截成空文件 → 误报 FAIL。

## 第五轮：`win-admin` 重接、打开交付、下发真卡 → 被 7 天免费额度挡住（2026-12-31）

`win-admin`（`Admin@100.64.0.5`，`windows-admin-control` 私钥）此前项目目录是 `C:/facet/root`（不是 git 仓）。
本轮先在它上面 `git clone http://100.64.0.2:19418/fleet-sandbox.git C:/facet/ws/facet`（HEAD `e39c0c0`，origin 正确），
再 onboard 打开交付（`--root C:/facet/root --project-root C:/facet/ws/facet --capabilities windows,lean,ngspice,doubao-acp --task-name facetwork --git-delivery 1 --git-remote origin --git-base-ref main`）全绿：
`STOP_NODE 22936` → `NODE_PROC=20856`，启动器是 bash 变体 `start-node.sh`，逐行确认
`L10 export FACET_WORK_GIT_DELIVERY="1"`、`L11 ...GIT_REMOTE="origin"`、`L12 ...GIT_BASE_REF="main"`、`PROJECTS='{"facet":"C:/facet/ws/facet"}'`。
（注意：PowerShell 5.1 默认 ANSI 读 UTF-8 文件时中文注释会变乱码，看起来像注释把下一行 `export` 吞了；必须按 UTF-8 读/看原始字节再判断。）

随后下发交付真卡 `win-admin-delivery-20261231`，`working` 约 10 秒后判 `fail`：
`failureClass=quota_exhausted`、`failureReason=quota notice in turn text: 免费额度已用完`，
账本 `seq≈2120` 的 `output` 原文是：**“近 7 天免费额度已用完，预计1月5日 04:53 恢复。开通订阅畅享更多额度。”**
内核从提示里解析出恢复时刻，把 `failureRetryAt=nextAt=2027-01-04T20:53:00Z`（= 本地 2027-01-05 04:53），`quotaRearms=1`——与提示一致。

「没额度也能用、发个继续就会接着干」在 `win-admin` 这个账号上不成立：紧接着新发一张 `win-admin-delivery-continue-20261231`（prompt 写「继续刚才没做完的任务…」），
同样 ~11 秒就结算为 `quota_exhausted`，`output` 还是同一条 7 天免费额度提示（`seq 2121`，`latency 6691`）。可见这个账号是免费 7 天额度窗口见底，
不是「一轮跑久了才耗尽」，再发多少张都是同一条提示；要让它干活得把 `C:/Users/Admin/AppData/Local/doubao_cli` 换成有额度的账号重新 `doubao login`
（换账号后按经验条目要求重接 ACP），或等到 2027-01-05 04:53。两张测试卡已 `work cancel`（state=`abandoned`），
早先的 `win-admin-quota-rearm-1` / `win-admin-quota-backoff-1` 仍在 pending，`nextAt` 同为恢复时刻。


## 第六轮：win-admin 换成有额度账号 → 首单交付 + 三机同轮并行交付（2026-12-31）

用户在 `win-admin` 上把 `doubao.exe` 换成另一个账号登录（`auth status --verify`：用户 ID 由 `3753048586351163` 变为 `560077828011808`，设备 ID 不变）。
CLI 换账号后要重启 ACP 连接，所以原参数重跑一遍 onboard（`STOP_NODE 20856` → 新 `NODE_PROC`，全绿，`GIT_DELIVERY=1 / GIT_REMOTE=origin / GIT_BASE_REF=main` 未变）。

- `win-admin-delivery-20261231b`（`src/array.mjs` 的 `unique()` + `test/array.test.mjs`）：`working` 约 40s，`committed`/`verdict=pass`；
  账本 `seq 2126` `latency 44148ms`，`output` 收尾 `WINADMIN-DELIVERY-OK`（`node --test` 11/11）。
  交付分支 `facet-work/win-admin-delivery-20261231b` = `ee31b9b`，中央合并 `ca1d1eb`，
  `files:["src/array.mjs","test/array.test.mjs"]`，`origin/main` 推到 `ca1d1eb`，`node --test` 11/11。
- 三机同轮并行（同一基线 `ca1d1eb`，改互不相交的文件，03:19:23–03:20:58 三台都在 working）：
  - `win-admin-round2-20261231`（`src/array.mjs` 追加 `chunk()` + `test/chunk.test.mjs`）→ 交付 `bab89c5` → 合并 `220c7d6`，`files:["src/array.mjs","test/chunk.test.mjs"]`；
  - `xinru2-number-20261231`（新 `src/number.mjs` `clamp()` + `test/number.test.mjs`）→ 交付 `867fe1f` → 合并 `8c064a3`；
  - `xinru3-object-20261231`（新 `src/object.mjs` `pick()` + `test/object.test.mjs`）→ 交付 `7ab2fe9` → 合并 `772a2b2`。
  三张卡全部 `committed`/pass，中央依次合并，最终 `origin/main=772a2b2`，`node --test` **16/16**。


## 第七轮：Fleet 控制器自动 Goal Loop 驱动 win-admin 两轮 + 修「中央仓库落后 origin/main」缺陷（2026-12-31）

手工 `work declare` 只证明「单卡能交付」；本轮把**线上 Fleet 控制器**（launchd `com.finddata.facet-fleet-goal-driver` → Wanxing fleet-runner → `facet fleet up --config fleet-git/fleet.json`）
也真跑了一遍，过程中发现一个会卡死自动化的真实缺陷并修掉。

### 缺陷：中央克隆 `fleet-git/central` 落后于 origin/main 时，集成交付必然失败

- 控制器用的中央仓库 `/Users/chengsishi/finddata/fleet-git/central` 停在 `ac9869b`（2026-12-29 的 `goal-fleet-chengsi-v8-r2` 合并），
  而共享 origin（`http://127.0.0.1:19418/fleet-sandbox.git` = `100.64.0.2:19418`）的 main 已被手工轮次推到 `772a2b2`。
- 原 `integrateGitDelivery`（`lib/facet-work-git-delivery.js`）直接 `fetch <branch>` + `merge` 到**当前 HEAD**，再 `push HEAD:main`：
  在落后克隆上合并出来的是旧基线（ac9869b）上的新提交，推回 origin 必被 non-fast-forward 拒绝（`DELIVERY_PUSH_BACK_FAILED`），
  而且本地验证跑的是缺了 772a2b2 全部改动的树。`goal-loop-work-adapter.js` 在 `committed` 后调的就是这个函数，所以 Fleet 一驱动就炸。
- 修法（`ebdd80fde9`）：合并前先把基线 **fetch + 对齐**——
  `fetch <remote> +refs/heads/<baseRef>:refs/facet-delivery-base/<baseRef>`；
  HEAD 是 origin 基线的祖先且工作区干净 → `merge --ff-only <baseSha>` 快进（记录 `baseFastForwardedFrom`）；
  origin 基线是 HEAD 的祖先（本地领先）→ 不动；两者分叉 → 显式 `DELIVERY_BASE_DIVERGED`；脏工作区拒绝并报 `INTEGRATION_WORKTREE_DIRTY`；fetch 失败 `DELIVERY_BASE_FETCH_FAILED`。
  返回值带 `baseRef/baseSha/(baseFastForwardedFrom)`。单测 `test/facet-work-git-delivery.test.mjs` 补两条（落后快进到 origin 基线再合并并推回、
  真分叉拒绝），`node --test` **8/8** pass。

### 铺到线上控制器

- 用 esbuild 0.25.10（`FACET_ESBUILD` 指向 `/tmp/esbuild-tool/...`，npmmirror 装的）在 `paas-tide-pump-wt` 里重建 CLI bundle：
  `facet/cli/dist/facet.js` sha256 前 16 位 `a3f21c0127ad…` → **`504bbd1a8fe94f88`**（bundle 含 `DELIVERY_BASE_FETCH_FAILED`；构建自带 smoke 全过；旧 bundle 备份 `/tmp/facet-dist-prev-a3f21c.js`）。
  `pump-wt` 的 `lib/facet-work-git-delivery.js`、`test/…` 从 `gitee/main` 取到修复版（清掉它那个 03:11 遗留的 0 字节 `index.lock` 后才取得动）。
- `launchctl kickstart -k gui/$(id -u)/com.finddata.facet-fleet-goal-driver` 重启：fleet-runner 换新 pid，`fleet_controller_leader` 重新抢锁成为 leader，tick 恢复。
  该修复只作用于中央控制机（`integrateGitDelivery` 只在控制器跑），三台 Windows 节点的 dist `a3f21c0127ad` 未动。

### 真 goal 自动跑通（`fleet-winadmin-v1`，`execution.node=win-admin`）

`facet goal declare --file` 声明（goal 库 `facet_fleet_test`）：预算 `maxRounds 4 / maxLocalAttemptsPerRound 2 / maxCiRetriesPerRound 1`，
`verification.localCommand=ciCommand="node --test"`，两个候选（`c-date-iso` 新建 `src/date.mjs`+`test/date.test.mjs`；`c-set-ops` 新建 `src/set-ops.mjs`+`test/set-ops.test.mjs`）。
控制器 15s 轮询自动接单，全程无需手工 `work declare`/`integrateGitDelivery`：

| 轮 | 候选 | work 任务 | 节点交付 | 中央合并 | 验证 |
|---|---|---|---|---|---|
| r1 | c-date-iso | `goal-fleet-winadmin-v1-r1-a1-c0` | `635caa6` | `2d39e9e` | local_green + ci_green（exit 0） |
| r2 | c-set-ops | `goal-fleet-winadmin-v1-r2-a1-c0` | `5179ceb` | `d94fb67` | local_green + ci_green（exit 0） |

- 中央仓库 reflog 直接看到修好的那段：`772a2b2 HEAD@{04:00:30}: merge 772a2b2…: Fast-forward`（ac9869b → 772a2b2）→ `2d39e9e merge 635caa6…` → `d94fb67 merge 5179ceb…`。
- goal 结束：`status=completed`、`pauseReason=candidates_exhausted`、`totalRounds=2 / verifiedRounds=2 / localAttempts=2 / ciRetries=0`。
- 终态：`origin/main=d94fb67`，中央仓库 `node --test` **18/18** pass，工作区干净。


## 第八轮：三 goal 同轮并发驱动三台节点 + 新 bundle 铺到三台 Windows + 铺后冒烟（2026-12-31）

### 三 goal 同时驱动三台节点（控制器真并发）

04:03:21 一次声明三个 goal：`fleet-xinru3-v1`（`win-xinru3`）、`fleet-xinru2acp-v1`（`win-xinru2-acp`）、`fleet-winadmin-v2`（`win-admin`），
各 1 个候选（`src/text.mjs` / `src/range.mjs` / `src/reverse.mjs` 最新文件，改互不相交的新文件）。控制器同 cycle 内逐个 `driveGoal` 派卡，三台节点真同时干活：

| goal | 节点 | 候选 | 账本 windowStart → 结算 | 结果 | 交付 → 合并 |
|---|---|---|---|---|---|
| fleet-winadmin-v2 | win-admin | c-reverse-str | 20:03:37.104Z → 20:03:44.476Z | pass（latency 38966） | `99a0c06` → `cb14fb6` |
| fleet-xinru2acp-v1 | win-xinru2-acp | c-range-fn | 20:03:39.501Z → 20:03:55.833Z | pass（latency 33924） | `019dc94` → `4d443c8` |
| fleet-xinru3-v1 | win-xinru3 | c-text-titlecase | 20:03:40.483Z → 20:03:51.446Z | pass（latency 37730） | `28a9e61` → `a32d83a` |

三个 `windowStart` 相差 3.4s 内、三个 working 窗口互相重叠——同轮真并发成立。三次合并都落在不断前进的 main 上（04:04:28 → 04:04:46 → 04:04:48，靠第七轮修的「合并前先快进对齐 origin」），
三个 goal 全部 `completed`（各 `rounds 1 / verified 1`），终态 `origin/main=a32d83a`，中央 `node --test` **21/21** pass。

### 新 bundle 铺到三台 Windows 节点

- 铺之前三台节点的 `dist/facet.js` 都是 `58ccb4b10da46927`（4640090 字节），新 bundle 是 `504bbd1a8fe94f88`（4637102 字节，来自第八轮前 pump-wt 重建）。
- 路径：win-admin `C:/facet/app/node_modules/@finddatatechnology/facet/dist/facet.js`（npm 布局）；xinru2 / xinru3 `C:/facet/facet-app/node_modules/@finddatatechnology/facet/dist/facet.js`（pnpm 布局）。
- 做法：scp 到 `C:/facet/cache/facet-504bbd1a.js` 并核对远端 sha → 备份旧件 `C:/facet/cache/facet-prev-58ccb4b10da46927.js` → `Stop-ScheduledTask` + 杀 `facet.js work up` 旧进程 → 覆盖 dist → `Start-ScheduledTask`：
  `win-admin NODE_PROC=27584`（旧 16572）、`win-xinru2-acp NODE_PROC=10032`（旧 2008）、`win-xinru3 NODE_PROC=5752`（旧 7860）；三台 `NEW_SHA=504bbd1a8fe94f88`，`work nodes` 心跳 0–26s 均 online。
- 铺后冒烟 goal `fleet-xinru3-v2`（候选 c-trim-all：`src/trim.mjs` + `test/trim.test.mjs`）：第一拍撞上 12-29 遗留同名失败任务
  `goal-fleet-xinru3-v2-r1-a1-c0`（`predicate_failed / worker_lost: lease expired`，`work declare` 不覆盖旧 id）→ `harness_blocked(infra_failed)` 走 `harnessRetry` 生成 `-h1` 任务 `goal-fleet-xinru3-v2-r1-a1-c0-h1` →
  `committed/pass`，交付 `b629a19` → 合并 `19362f0`（`files:["src/trim.mjs","test/trim.test.mjs"]`），local_green + ci_green，goal `completed`（rounds 1 / verified 1，localAttempts 1 未消耗）。
  终态 `origin/main=19362f0`，中央 `node --test` **22/22** pass。
  → 声明 goal 时 `goalId` 不要与历史 round 任务 id 冲突（`goal-fleet-<goalId>-r<round>-a<attempt>-c<idx>` 已存在就不会被覆盖，首拍会先撞旧卡）。

## 第九轮：修「轮次任务 id 被历史卡占用 / 时间戳单位 / 额度停摆」三个真缺陷，并用精确占位复现（2026-12-31）

第八轮铺包后冒烟撞出的 `predicate_failed / worker_lost` 不是偶发：round 的任务 id 是确定性的，只要同名历史卡存在，round 就会把它当成自己的卡。顺着这条线查出三个叠在一起的缺陷。

### 缺陷一：round 任务 id 被占时「继承旧卡终态」

round 的任务 id 形如 `goal-<goalId>-r<round>-a<localAttempts>-c<ciRetries>[-h<N>]`，而 work store **不覆盖已存在 id**。
历史卡（旧 goal 残留、或别处声明的卡）占住该 id 时，round 直接 `get(taskId)` 拿到它并继承其终态：12-29 的旧卡被记成 infra 失败、白吃一次 `harnessRetry`；
`v3` 实验里一张 `abandoned` 旧卡被记成 `local_attempt_failed`、白吃一个 logical attempt（a1→a2）。

修复（`lib/goal-loop-work-adapter.js`）：

- 新增 `roundTaskAdoption(task,{goalId,round,toleranceMs=1e3})`：任务没有 `input.goalLoop` 或 goal/round 对不上 → `foreign`；`createdAt` 早于 round `createdAt` 超过容差 → `stale_before_round`；都通过才算 own。
- 新增 `resolveGoalRoundWorkTaskId(workEngine,goalId,round)`：被占则依次试 `-x1…-x5`（`ROUND_TASK_ID_MAX_SHIFTS=5`），全被占返回 `shift_exhausted`——显式报错而不是静默复用。
- `driveGoal` 每拍先解析一次（`execution.workTaskId` 已绑定就钉住），移位时记 `round_task_id_resolved` 事件。

### 缺陷二：goal store 的时间是 bigint 毫秒，陈旧判定静默失效

`goal_rounds.created_at` 在 PG 里是 **bigint 毫秒**（实测 `'1798664367944'`，`pg_typeof=bigint`），`Date.parse("1798664367944")` 得 `NaN`，
比较 `NaN < x` 恒 false → 陈旧判定被整段跳过，旧卡照样被采纳。`v3` 实验失败的正是这个原因。

修复：新增 `toEpochMs()` 统一吃 ISO 串 / `Date` / number / 纯数字毫秒串，`roundTaskAdoption` 两侧都用它。

### 缺陷三：`quota_exhausted` 在 round 层被判不可重试，goal 永久挂着

内核 `classifyHarnessFailure` 对额度停止返回 `quota_exhausted, retryable:false`——这是**turn 内**不重试的正确语义，
adapter 却按 `task.failureRetryable === true` 直接搬进 round 层，于是 `harness_blocked` 永不到期，只能人手动 `goal continue`。

修复：round 层 `retryable = failureRetryable === true || failureClass === "quota_exhausted"`；`retryAfterMs` 优先取 `task.failureRetryAt`（内核若从提示里解析出恢复时间就按它等），否则回落 `config.harnessCooldownMs`。

### 测试

- 新增 `test/goal-loop-round-task-id.test.mjs`（10 例）：missing/base 采纳、own 采纳、ISO 陈旧移位、**bigint-ms 陈旧移位**（缺陷二的回归例）、`foreign_goal`、双占位移到 `-x2`、已绑定钉住、已绑定的终态卡、6 个 id 全占则 `shift_exhausted`、1s 时钟容差。
- `test/facet-goal-loop-drive-pg.test.mjs` 的 quota 用例原断言「executor 在 turn 内重试 7 次后落账」，与内核现行语义矛盾 → 改为 1 并注明「round 层等待才是恢复手段」。
- 真跑：`FACET_GOAL_TEST_PG_URL=postgres://chengsishi@127.0.0.1:5432/facet_fleet_test TIDE_ALLOW_PG_IN_TESTS=1 node --test test/facet-goal-loop-drive-pg.test.mjs test/facet-work-git-delivery.test.mjs test/goal-loop-round-task-id.test.mjs` → **34/34** pass（drive PG 16 + git-delivery 8 + round-id 10）。

### 上线与 live 取证

- 重建 `facet/cli/dist/facet.js` → `5dfe7634f68b1d08`（4551.5 KiB），`launchctl kickstart -k` 重启控制器（新 leader）；三台 Windows 节点铺同版：
  `win-admin NODE_PROC=24288`、`win-xinru2-acp NODE_PROC=9768`、`win-xinru3 NODE_PROC=10752`，`NEW_SHA=5dfe7634f68b1d08`，旧件备份 `C:/facet/cache/facet-prev-504bbd1a8fe94f88.js`。
- 正向复现 `fleet-xinru2acp-v4`（win-xinru2-acp，候选 c-chunk-arr：`src/chunk.mjs` + `test/chunk.test.mjs`）：
  先造一张占住**精确 id** 的废弃卡 `goal-fleet-xinru2acp-v4-r1-a1-c0`（`abandoned`，`createdAt=2026-12-30T21:03:22.206Z`），再声明 goal。
  round 没有采纳它，落到 `goal-fleet-xinru2acp-v4-r1-a1-c0-x1`；该卡在 harness 层结算 `abandoned`（`failureClass=agent_failed`，同一提示在 a2 一次过，按 harness 侧偶发记，不归因驱动器），
  消耗一个 logical attempt 后 a2 交付 `59a0f20` → 合并 `e634e50`（`files:["src/chunk.mjs","test/chunk.test.mjs"]`），local_green + ci_green，goal `completed`（rounds 1 / verified 1），中央 `node --test` **27/27**。
- 反证（修前行为）：`fleet-xinru2acp-v3` 用同一招占位，旧卡被采纳并记 `local_attempt_failed: settled abandoned`，a1→a2；`fleet-xinru2acp-v2` 占位卡造在 a0（round 从 a1 起）故未触发移位，正常交付 `efaaa15` → 合并 `2b4e736`，26/26。
- 铺包后冒烟 `fleet-xinru3-smoke-20261231`（win-xinru3，候选 c-triple-fn：`src/triple.mjs` + `test/triple.test.mjs`）：一枪过，交付 `d1e236d` → 合并 `a371fa6`，local_green + ci_green，中央 `node --test` **30/30**，`origin/main=a371fa6`。
- 操作坑：`goalId` 也不能复用——`fleet-xinru3-v3` 被 12-29 留下的 paused goal 占着，`goal declare` 直接 `GOAL_ALREADY_EXISTS`，得换新 goalId。

### 缺陷四：ACP 会话以 `stopReason unknown` 中止，被记成逻辑失败、两次就把 goal 打死

Windows 节点上偶发：会话起来 13–25 秒就结束，账本 `failureReason` 是 `stopReason 'unknown' is not a successful end`、`failureClass=agent_failed`。
这类会话一次工具都没调、什么都没改，是传输/会话层掉线，却按逻辑失败吃掉一个 `localAttempts`；`maxLocalAttemptsPerRound=2` 时两连击就把 goal 挂成 `local_attempts_exhausted`，等人手动续。
实测频率不低：`fleet-xinru3-v5` 的 a1、a2 连撞两次，`fleet-xinru2acp-v4` 的 `-x1` 也撞过一次。

修复（`lib/goal-loop-work-adapter.js`）：新增 `transientHarnessAbort`——`failureClass==="agent_failed"` 且 `failureReason` 命中 `/stopReason ['"]?unknown['"]? is not a successful end/i` 时，按 infra 处理：
走 `harness_blocked`（同 session、`localAttempts` 不变、`harnessRetries+1`、按 `harnessCooldownMs` 等待），事件里 `failureClass` 记成 `infra_failed` 并带 `transient:true`，重试仍受 `harnessRetry.maxAttempts` 上限约束。
新增单测：假执行器直接 `{text:"", stopReason:"unknown"}` → 断言 `waiting_harness` 的 `failureClass=infra_failed`、`nextTaskId=…-h1`、`localAttempts` 仍为 1、`goalStatus=active`、不出现 `…-a2-c0`。

### 缺陷五：轮次卡自带 `cadence.at = now+1s`，声明稍慢就「生下来就过期」

round 卡原来写成一次性 `cadence: {kind:"at", at: iso(ms+1000)}`，`ms` 是**本拍开始**时取的时钟；而声明本身要走校验 + PG 写入，实测 1.6–1.7s。
于是 `createdAt` 已经晚于 `at`，内核按「一次性卡的时刻已过 = expired」直接结算 `not_executed/expired`（实测 `cadenceAt 21:31:18.078Z < createdAt 21:31:18.754Z`），
而 adapter 又把 `not_executed/expired` 当逻辑失败——卡一次都没跑，attempt 就没了；`fleet-xinru3-v7` 两拍全 expired 直接暂停。

修复：round 卡**不带 cadence**——内核里「没有 cadence 的一次性卡恰好拥有一个窗口，没有什么可以被漏掉」，声明即到期、任意一次 tick 都能领，永远不会被判过期。

### 第二轮上线（`57f617ce932e1d26`）与 live 取证

- 测试：`34/34 → 35/35`（本轮新增 stopReason-unknown 用例；卡形状断言改为 `card.cadence === null`）。
- 重建 `facet/cli/dist/facet.js` → `57f617ce932e1d26`（4551602 B，含缺陷四、五），`launchctl kickstart -k` 重启控制器（leader `Bruces-Mac-75.local-59592`）；三台 Windows 同步铺开：
  `win-admin NODE_PROC=16192`、`win-xinru2-acp NODE_PROC=10312`、`win-xinru3 NODE_PROC=7000`，`NEW_SHA=57f617ce932e1d26`，旧件备份 `C:/facet/cache/facet-prev-5dfe7634f68b1d08.js`。
- 缺陷四的 live 证据：`fleet-xinru3-v8` 的 a2 撞上 `stopReason 'unknown'`，round 记的是 `harness_blocked(retryable:true, transient:true, failureClass:infra_failed, nextTaskId=…-h1)`——不再记 `local_attempt_failed`，attempt 没被吃掉。
- 缺陷五 + 三机并行 live 取证（同一 bundle、三 goal 同轮声明，候选互不相交）：`fleet-winadmin-v6`（`src/inc.mjs`）、`fleet-xinru2acp-v6`（`src/dec.mjs`）、`fleet-xinru3-v9`（`src/flip.mjs`），三个 goal 都只有 `local_green,ci_green` 两条事件（零失败、零 expired），
  依次交付 `63d8687 → ae1df96`、`7043e3c → 05f3dee`、`ce5849e → 4e9ff2d`，`origin/main=05f3dee`，中央 `node --test` **44/44** pass。
- 铺 `57f617ce` 后冒烟 `fleet-xinru3-v10`（`src/halve.mjs` + 测试）：一枪过，交付 `763551d` → 合并 `702d68a`，中央 `node --test` **46/46**；`work nodes` 三台 online。

## 第十轮：修「resume 之后立刻 budget_exhausted」与「内核额度重排 vs goal-loop 重试」两处真缺陷（2026-12-31）

### 缺陷六：`goal resume` 作废的 cancelled 轮仍占 `maxRounds` 预算，paused goal 永远救不回来

live 复现：对已被缺陷四误杀的 `fleet-xinru3-v8`（paused / `local_attempts_exhausted`）执行 `facet goal resume`，
round 1 被置 `cancelled (pauseReason=resumed)`、goal 回 `active`；15 秒后控制器下一拍自动 drive，goal 立刻变成 `paused / budget_exhausted`（rounds 1 / verified 0）——轮次预算 `maxRounds:1`，而 `computeGoalStats.totalRounds` 把 cancelled 轮也算进去，`decideNextAction` 用 `totalRounds >= maxRounds` 判定预算耗尽，于是 resume 等于空转，被缺陷误伤的 goal 永远回不来。

修复（`lib/goal-loop.js`）：
- `computeGoalStats` 新增 `budgetedRounds`（非 `cancelled` 的轮次数），`roundsRemaining = maxRounds - budgetedRounds`；
- `decideNextAction` 改用 `stats.budgetedRounds >= maxRounds` 判 `budget_exhausted`（真正有 verified/abandoned 轮时才耗尽）；
- 新开轮的 `roundNumber` 取 `max(roundNumber)+1`，不在 cancelled 轮上撞号。
- 单测（`lib/goal-loop.test.mjs`）：`maxRounds:1` + 一个 cancelled 轮 → `budgetedRounds=0 / roundsRemaining=1 / start_round / roundNumber=2`；一个 verified 轮 → 仍 `pause / budget_exhausted`。

### 缺陷七：work 内核「额度无恢复时刻 → 短冷却重排同一张卡」与 goal-loop 的 harness_blocked 重试打架

另一车道在 `79592f5f00` 让 work 内核把「一次性卡撞 `quota_exhausted`」从直接落 `predicate_failed` 改成 `pending + nextAt=now+30s` 重排（最多 2 次）。
对 goal-loop 轮次卡来说，这造成了双重状态机：内核把卡重排回 `pending`，adapter 只看见 `waiting_work` 就 break——round 没记 `harness_blocked`、`harnessRetries` 不涨、`goal continue` 认为「没在等」；真到点后内核还会把这张卡再跑一遍（同一个 goal 会话又跑一次，和 goal-loop 自己的 `-hN` 重试重复）。
实测后果：`test/facet-goal-loop-drive-pg.test.mjs` 8 个配额/续跑用例全红（`execute_work` 后动作停在 `waiting_work`，不再有 `round_event`+`waiting_harness`）。

修复（`lib/goal-loop-work-adapter.js`）：`runNow` 之后若 `task.state==="pending" && lastRunState==="predicate_failed" && failureClass==="quota_exhausted"`（即内核刚把它额度重排），视为「轮次级配额中断」——先 `workEngine.cancel(taskId)`（置 `abandoned`，防节点 work tick 把重排卡再跑一遍），再走既有 `harness_blocked` 分支（同 session、不吃 `localAttempts`、`harnessRetries+1`、按 `harnessCooldownMs` 等、下一张卡 `-hN`）。
配额用例断言随之更新：`firstTask.quotaRearms===1`（内核确实先重排过）且最终 `state==="abandoned"`，round 仍记 `harness_blocked`。

### 测试与上线

- `test/facet-goal-loop-drive-pg.test.mjs` + `test/facet-work-git-delivery.test.mjs` + `test/goal-loop-round-task-id.test.mjs` + `test/facet-goal-loop-pg.test.mjs` + `lib/goal-loop.test.mjs` + `test/facet-work-quota-rearm-no-eta.test.mjs` → **54/54** pass。
- 重建 `facet/cli/dist/facet.js` → `007c7cf2b373ac71`（4588.8 KiB），`launchctl kickstart -k` 重启控制器（leader `Bruces-Mac-75.local-31329`，cycle 1 @22:01:49Z）。节点侧无需铺新包（本轮改动只在控制器/适配器与 goal-loop 纯逻辑）。
- live 取证（控制器自动驱动，win-xinru3）：
  - `fleet-xinru3-v8`：resume → round 1 记 `cancelled (resumed)`，预算 `budgetedRounds=0` → 控制器开 round 2（`goal-fleet-xinru3-v8-r2-a1-c0`）→ 事件只有 `local_green,ci_green` → 交付 `ba5a693` → 合并 `31cb1c8`（`files:["src/subone.mjs","test/subone.test.mjs"]`），goal `completed`（rounds 2 / verified 1）；
  - `fleet-xinru3-v7`：同型 → round 2（`goal-fleet-xinru3-v7-r2-a1-c0`）→ 交付 `830e18e` → 合并 `db1a6a2`（`files:["src/addone.mjs","test/addone.test.mjs"]`），goal `completed`；
  - 中央克隆 `fleet-git/central` HEAD `db1a6a2`，`node --test` **50/50** pass（46 + subone/addone 各 2 例）。

## 第十轮续：三台被误伤的 paused goal 全部救回、`goal continue` 提示修正、三节点对齐 `79b85ba1` 并冒烟（2026-12-31）

### 第三个被救回的 goal（`fleet-xinru3-v5`）— 顺带验证了缺陷四在真实 round 里生效

`fleet-xinru3-v5`（candidate `c-negate-fn`，`src/negate.mjs` + 测试）此前同样因缺陷四被误杀成 `paused / local_attempts_exhausted`（round 1 两连 `local_attempt_failed`）。resume 后控制器开 round 2：
- a1 真实撞上 `stopReason 'unknown' is not a successful end` → round 记 `harness_blocked (failureClass=infra_failed, retryable=true, transient=true, nextTaskId=goal-fleet-xinru3-v5-r2-a1-c0-h1)`，`local_attempts` 仍 1；
- 30s 冷却后控制器发 `-h1` 卡 → 节点交付 `cab6985` → 合并 `70455b9`（`files:["src/negate.mjs","test/negate.test.mjs"]`），round 2 `verified`（事件 `harness_blocked → local_green → ci_green`），goal `completed`；
- 至此三台被缺陷四误杀的 goal（`v5`/`v7`/`v8`）全部 `resume → 自动跑通 → 合并`；中央 `node --test` **53/53**。

### 缺陷八：`goal continue` 对 paused / completed goal 报 `no_open_round` 并指向 `goal drive`

`harnessWaitInfo` 在没有 open round 时一律返回 `reason:"no_open_round"`——paused goal（paused round 不算 open）也走这条，于是 `facet goal continue --goal <paused>` 回「goal 当前没有打开中的 round；用 facet goal drive 推进下一拍」，而 drive 对 paused goal 是 no-op，用户按提示做永远推不动。
修复：`harnessWaitInfo` 无 open round 时按 goal 状态命名原因（`goal_paused` + `pauseReason` / `goal_completed` / `no_open_round`）；
`continueNotWaitingResult` 的提示：paused → 「goal 处于 paused（<pauseReason>），continue 不会绕过暂停；确认后执行 facet goal resume --goal <id>」；completed → 用 `facet goal add-candidate` 扩展。
单测：`test/goal-loop-round-task-id.test.mjs` 新增 `harnessWaitInfo` 三态用例（11 例）。live：`goal continue --goal fleet-xinru3-v3`（operator_paused）→ `reason:"goal_paused"` + 提示 resume；`fleet-xinru3-v10`（completed）→ `reason:"goal_completed"` + 提示 add-candidate。

### 上线：bundle `79b85ba1b1b97101` 铺齐控制器与三台 Windows，铺后冒烟

- 测试 55/55（6 套：drive PG / git-delivery / round-id(11) / goal-loop PG / goal-loop 单测 / 内核额度重排）。重建 `facet/cli/dist/facet.js` → `79b85ba1b1b97101`（4591.2 KiB）；`launchctl kickstart -k` 重启控制器（leader `Bruces-Mac-75.local-66939`，cycle 1 @22:12:35Z）。
- 三台 Windows 同版铺开（`C:/facet/cache/facet-79b85ba1b1b97101.js` → 覆盖 dist；旧件备份 `C:/facet/cache/facet-prev-57f617ce.js`，原 `57f617ce932e1d26`）：
  `win-admin NODE_PROC=24672`、`win-xinru2-acp NODE_PROC=3972`、`win-xinru3 NODE_PROC=9932`，`NEW_SHA=79b85ba1b1b97101`；`work nodes` 三台 online。
- 铺后冒烟 `fleet-winadmin-v7`（win-admin，`src/ispositive.mjs` + `test/ispositive.test.mjs`）：控制器自动驱动，约 80s 完成，事件 `local_green,ci_green`，交付 `8c08b38` → 合并 `163973d`，中央 `node --test` **56/56**。

## 第十一轮：`execution.nodes` 多机节点池（单个 goal 跨三机轮转）

- 目标：一个 goal 的多个候选不再是「整条 goal 钉死在一台机器」，而是按 round 把工作卡轮转到不同节点上，
  三台 Windows（`win-admin` → `win-xinru2-acp` → `win-xinru3`）共同完成同一个 goal。
- 改动：
  - `lib/goal-loop.js`：`DEFAULT_GOAL_EXECUTION` 新增 `nodes: []`，`normalizeGoalExecution` 接受 `execution.nodes`（字符串数组，`optionalStringList` 归一；单字符串沿用既有宽松规则折成 1 元数组；非数组/空项仍 `GOAL_CONTRACT_INVALID`）。
  - `lib/goal-loop-work-adapter.js`：新增导出纯函数 `goalRoundNode(config, round)`——显式 `node`（contract 的 `execution.node` 或 `--node`）优先且钉死所有轮；否则 `nodes[(roundNumber-1) % nodes.length]`，空池返回 `null`。
    `resolveGoalWorkConfig` 返回 `nodes`；`buildGoalRoundWorkCard` 的 `requires.node` 改为 `goalRoundNode(config, round)`（逐轮取值）；`drive` 的 config echo 带上 `nodes`。
  - 测试：`lib/goal-loop.test.mjs` 新增 `execution.nodes` 归一用例（默认 `[]`、三元素池、单字符串折 1 元、非法值报错，15 例）；`test/goal-loop-round-task-id.test.mjs` 新增 `goalRoundNode` 轮转/钉死/空池用例（12 例）。
    合计 6 套测试 **57/57**。
- 上线：重建 bundle `facet/cli/dist/facet.js` → `8d95e4418fd3e35a`（4591.5 KiB），`launchctl kickstart -k` 重启控制器（leader `Bruces-Mac-75.local-29680`，cycle 2 `activeGoals:0 errors:0`）；三台 Windows 铺同版（`C:/facet/cache/facet-8d95e4418fd3e35a.js`，旧件备份为 `dist/facet.js.prev`）：
  `win-admin NEW_SHA=8d95e4418fd3e35a NODE_PROC=26808`、`win-xinru2-acp NEW_SHA=8d95e4418fd3e35a NODE_PROC=4948`、`win-xinru3 NEW_SHA=8d95e4418fd3e35a NODE_PROC=6992`，`work nodes` 三台 online。
- live 取证：`fleet-multinode-v1`（`execution.nodes: ["win-admin","win-xinru2-acp","win-xinru3"]`，`budget.maxRounds: 3`，三个候选 `c-abs-fn` / `c-maxof-fn` / `c-minof-fn` 各建一对新文件）由控制器自动 Goal Loop 驱动，约 3 分钟跑完：
  - round 1 `c-abs-fn`：work 卡 `requires.node=win-admin`，交付 `66be988 facet-work(win-admin)` → 合并 `0d59560`，事件 `local_green, ci_green` → `verified`；
  - round 2 `c-maxof-fn`：work 卡 `requires.node=win-xinru2-acp`，交付 `a7ba8e6 facet-work(win-xinru2-acp)` → 合并 `1c192a7`，事件 `local_green, ci_green` → `verified`；
  - round 3 `c-minof-fn`：work 卡 `requires.node=win-xinru3`，交付 `82a481d facet-work(win-xinru3)` → 合并 `380a96b`，事件 `local_green, ci_green` → `verified`；
  - goal `completed`；中央仓库现有 `src/abs.mjs`、`src/maxof.mjs`、`src/minof.mjs` 及对应测试，`node --test` **61/61**。
  - 验证方式：`work show <taskId>` 的 `task.card.requires.node` 逐轮为 `win-admin` / `win-xinru2-acp` / `win-xinru3`，且交付提交作者前缀 `facet-work(<node>)` 与之一致（说明确实是各节点自己领卡执行并交付）。

## 第十一轮续：轮次自己记住执行节点，`goal status` 直读每轮在哪台机器

- 缺口：多机轮转上线后，「这一轮到底在哪台机器上跑」只写在 work 卡的 `requires.node` 上，且必须逐张
  `work show` 才看得到；控制器 driven 路径下 `round.execution.driveContext.node` 是空的，`facet goal status`
  也完全不返回轮次。运维看不见分工，等于多机不可观测。
- 改动：
  - `lib/goal-loop-work-adapter.js`：`start_round` 之后立即把 `goalRoundNode(config, round)` 写进
    `round.execution.node`；每次进入 drive 循环时对历史轮（`execution.node` 为空）做一次补齐，旧轮也能被读到。
  - `facet/cli/goal-commands.mjs`：`goal status` 新增 `rounds[]` 摘要——`roundNumber / roundId / candidateId /
    status / node / workTaskId / localAttempts / ciRetries / harnessRetries / pauseReason / lastEvent`。
  - 测试：`test/facet-goal-loop-drive-pg.test.mjs` 新增「drive records the owning node on the round itself (pin and pool)」，
    断言单节点钉死、节点池 round 1 取 `nodes[0]`、且 `execution.node` 能从 PG 读回；6 套合计 **58/58**。
- 上线：bundle `e54ed3b1501f9e1b`（4592.1 KiB），`launchctl kickstart -k` 重启控制器（leader
  `Bruces-Mac-75.local-67263`，cycle 1 errors=0）；三台 Windows 铺同版：`win-admin NEW_SHA=e54ed3b1501f9e1b NODE_PROC=25460`、
  `win-xinru2-acp NEW_SHA=e54ed3b1501f9e1b NODE_PROC=7152`、`win-xinru3 NEW_SHA=e54ed3b1501f9e1b NODE_PROC=6892`。
- live 取证：`fleet-multinode-v2`（`execution.nodes:["win-admin","win-xinru2-acp","win-xinru3"]`，3 候选 `c-ceil-fn`/
  `c-floor-fn`/`c-sqrt-fn`）由控制器自动驱动，约 6 分钟完成；`facet goal status` 直接读出：
  `r1 c-ceil-fn verified node=win-admin`、`r2 c-floor-fn verified node=win-xinru2-acp`、`r3 c-sqrt-fn verified node=win-xinru3`，
  每轮 `lastEvent=ci_green`、`localAttempts=1`；中央合并 `037e56c facet-work(win-admin)`→`0baf9cd`、
  `7c1f0f4 facet-work(win-xinru2-acp)`→`8dad81b`、`936bf7b facet-work(win-xinru3)`→`319ba8c`，`node --test` **74/74**。

## 第十二轮：同一个 goal 多轮并行（`execution.maxParallel`）

- 缺口：多机节点池只做到「一轮跑一台机器」，一个 goal 的轮次仍然串行；三台机器里两台闲着等前一
  轮交付，多机并行只体现在不同轮之间，不体现在同一时刻。
- 改动：
  - `lib/goal-loop.js`：契约新增 `execution.maxParallel`（默认 1，整数 1..8，非法报 `GOAL_CONTRACT_INVALID`，
    上限常量 `MAX_GOAL_PARALLEL=8`）；新增 `openRoundsOf(rounds)`（所有 open 轮，按 roundNumber 升序）、
    `goalParallelLimit(goal)`（取契约）与 `goalParallelSlots(goal)`（再按机器池封顶：`nodes` 非空取
    `min(limit, nodes.length)`，显式 `node` 视为 1）；`decideNextAction` 改为并行感知——槽位已满 →
    `wait_round`（带 `rounds`），候选排序前用 `inFlight` 排除在途候选，ranked 为空且仍有在途轮 →
    `wait_round` 而不是 `no_eligible_candidates` 暂停。
  - `lib/goal-loop-store.js`：去掉 `idx_goal_rounds_one_open` 唯一索引（它把「同一 goal 只能有一个 open 轮」
    写死进了 schema），改为普通索引 `idx_goal_rounds_open`；`round_number` 唯一索引仍拦住重复开同一轮。
  - `lib/goal-loop-controller.js`：`recordGoalEvent` 支持 `roundId`——按轮落事件（找不到报
    `GOAL_ROUND_NOT_FOUND`），无 `roundId` 时沿用 `openRoundOf`；`pauseGoal` / `resumeGoal` 改为遍历
    `openRoundsOf` / 所有 paused 轮（并行 goal 暂停必须停掉每一轮，恢复必须退掉每一轮）。
  - `lib/goal-loop-work-adapter.js`：`resolveGoalWorkConfig` 带 `maxParallel`；drive 循环用
    `waitedRounds` 记「本轮已停等的轮」，一个 pass 里轮转推进所有在途轮；`waiting_work` /
    `waiting_harness` 由 `break` 改为「只停等该轮」；全部轮停等且槽位未满时再 `tickGoal` 开下一轮；
    7 处 `recordGoalEvent` 统一带 `roundId`。
  - 测试：`lib/goal-loop.test.mjs` 新增并行决策 16 例（maxParallel 2 时 r1 在途仍能开 r2、满槽后
    `wait_round` 带 2 轮、单机钉死 slots=1、0/99 报错）；`test/facet-goal-loop-drive-pg.test.mjs` 新增
    「一次 pass 开 r1/r2/r3、三张卡各绑一台机器、下一 pass 不再开新轮」与「并行 goal 暂停停掉每一轮、
    恢复退掉每一轮」两例；6 套合计 **64/64**。
- 上线：bundle `b6d84fd84e664058`（4594.3 KiB）重启控制器（leader `Bruces-Mac-75.local-36867`），三台
  Windows 铺同版：`win-admin NODE_PROC=20660`、`win-xinru2-acp NODE_PROC=3720`、`win-xinru3 NODE_PROC=596`。
- live 取证：`fleet-multinode-v3`（`execution.nodes` 三台 + `execution.maxParallel: 3`，候选 `c-clamp-fn` /
  `c-gcd-fn` / `c-sign-fn`）声明后一次 pass 就开出三轮并各绑一台机器：
  `r1 c-clamp-fn local_converging node=win-admin`、`r2 c-gcd-fn local_converging node=win-xinru2-acp`、
  `r3 c-sign-fn local_converging node=win-xinru3`，`stats.openRounds=3`、`nextAction=wait_round`。
  三台同时开工后：r2 交付 `2353845 facet-work(win-xinru2-acp)`→合并 `dcd5175`、r3 交付
  `aea2a84 facet-work(win-xinru3)`→合并 `4e0ceba`，各 `localAttempts=1`、`lastEvent=ci_green`；r1 在
  `win-admin` 连撞两次 `ACP session/new Internal error: MCP server startup failed.`（`harness_blocked`,
  `infra_failed`, 不吃 attempt），节点重启后 `-h2` 交付 `ba00cb9 facet-work(win-admin)`→合并 `c1d9412`，
  最终三轮全 `verified`、goal `completed`，中央仓库 `node --test` **89/89**。

## 第十二轮续：坏机器上的轮次自动转到健康机器 + 在途轮不被轮次预算处死

- 缺口（两处，均是 live 撞出来的）：
  1. `r1` 在 `win-admin` 上 `ACP session/new` 起不来（该机 MCP server 启动失败），adapter 只会按
     `harnessRetries` 在同一台机器上重试；池子里另有两台健康机器干等着，轮次却被一台坏机器钉死。
  2. 同一 goal 里 `maxRounds` 用尽时，只要还有轮次在途，`decideNextAction` 直接 `pause(budget_exhausted)`，
     在途轮被搁浅（它的 harness 重试再也等不到），真实进度被丢掉——`fleet-multinode-v3` 就是这样在
     r2/r3 已 verified、r1 还在跑的时候被暂停的。
- 改动：
  - `lib/goal-loop.js`：新增 round 事件 `node_failover`（允许 `local_converging` / `ci_pending`）——
    **只换机器不改状态、不动 attempt**，把 `execution.node` 换成新机器并累加 `nodeTried` 与
    `nodeFailures`（保留最近 10 条失败原因）。
  - `lib/goal-loop-work-adapter.js`：新增 `planNodeFailover(config, round, failureClass, detail)`——只对
    `infra_failed` 生效（额度停摆跟账号走、不跟机器走，仍原地等），显式 `node` 钉死时不做转移，池里
    没有未试过的机器时返回 null；`goalRoundNode` 改为**轮上已记录的 node 优先**于轮号轮转（否则转移
    后重试的卡又滑回坏机器）；`harness_blocked` 记录后立即尝试转移并继续推进同一轮。
  - `lib/goal-loop.js`：`decideNextAction` 的 `budget_exhausted` 与 `no_progress` 分支加在途保护——
    有 open 轮就 `wait_round`，没有才暂停。
  - 测试：`lib/goal-loop.test.mjs` 新增「在途轮活过轮次预算」与「`node_failover` 只换机器」两例；
    `test/facet-goal-loop-drive-pg.test.mjs` 新增「infra 失败把轮次转到池内另一台机器、坏机器不会再被问
    第二次、机器用尽后不再乱转」；6 套合计 **64/64**。
- 上线：bundle `2f27f25a79bdd473`（4597.3 KiB）重启控制器（leader `Bruces-Mac-75.local-1441`），三台
  Windows 铺同版：`win-admin NODE_PROC=24760`、`win-xinru2-acp NODE_PROC=13556`、`win-xinru3 NODE_PROC=12284`。
- 复盘：`fleet-multinode-v3` 被 `budget_exhausted` 暂停后 `goal resume`，在途的 r1 在 `win-admin` 重启
  节点后自己跑通（`-h2` → `ci_green`），goal 转 `completed`——正好验证了「在途轮必须活过预算」这条修复的
  现实必要性；故障转移本身由单测与 PG 集成用例覆盖（真机上未触发，因为坏机器重启后恢复）。

## 第十三轮：节点隔离（harness 层失败的机器短期移出调度 + `facet goal quarantine`）

- 缺口：一台机器在 harness 层起不来（`ACP session/new Internal error: MCP server startup failed.` → `infra_failed`）
  时，第十二轮续只能把**当前这一轮**转到池里另一台；下一个 goal 的轮次还是会先撞一次坏机（且并行时被它占掉
  一个槽位），调度层对「这台机器刚坏过」没有任何记忆。
- 改动（跨 goal 共享，存 PG）：
  - `lib/goal-loop-store.js`：新增表 `goal_node_quarantines`（`node_id` 主键、`quarantined_until`、`failures`、
    `reason`、`updated_at`）与 `quarantineNode`（同机重复隔离累加 `failures`、到期时间取较晚者）/
    `listNodeQuarantines({now})`（只列未到期的）/ `clearNodeQuarantine(nodeId)`。
  - `lib/goal-loop-work-adapter.js`：`nodeQuarantineMs`（默认 `600000`，`FACET_GOAL_NODE_QUARANTINE_MS`，
    0..3600000，0 表示关闭）；`goalRoundNode(config, round, quarantined)` 选机时先看显式钉死的 node、再找回
    轮上已记录的 `execution.node`，轮转时只在**未被隔离**的机器里挑（池里全被隔离才回退到全池）；drive 每轮
    `loadQuarantinedNodes`，并行槽位上限按**健康机数**封顶（隔离机不占容量）；`infra_failed` 触发
    `node_failover` 成功后自动把「离开的那台」写入隔离（action `node_quarantined`）；某台机器上的轮次
    `ci_green` 后若它还在隔离里则自动解除（action `node_quarantine_cleared`）。
  - `facet/cli/goal-commands.mjs`：新增 `facet goal quarantine --node <id> --seconds <n> [--reason <text>]`、
    `--list`、`--node <id> --clear`（seconds 1..86400，默认 600）；`goal status` 新增 `nodeQuarantine`
    字段（运维可见面）。顺手修了 `parseGoalArgs` 把 `--list` / `--clear` 当成带值标志导致文档里的写法
    直接 USAGE 的缺陷（`BOOLEAN_FLAGS` 补上 `list`、`clear`）。
  - 测试：`test/goal-loop-round-task-id.test.mjs` 新增「隔离机被跳过、轮上已记录的 node 优先」；
    `test/facet-goal-loop-drive-pg.test.mjs` 新增「PG 隔离表增删查/过期/累加 + drive 层跳过隔离机」与
    「`facet goal quarantine` CLI 的 set/--list/--clear」两例；6 套合计 **67/67**，drive-pg 单套 23/23。
- 上线：bundle `04e961ca65672fac`（4601.5 KiB）重启控制器（leader `Bruces-Mac-75.local-53522`），三台
  Windows 铺同版：`win-admin NODE_PROC=25272`、`win-xinru2-acp NODE_PROC=11544`、`win-xinru3 NODE_PROC=4504`。
  铺包时发现自动识别任务的脚本在 `win-xinru2-acp` 上会先匹配到另一条同名前缀任务（`FacetWorkNode`，Ready）——
  已改回显式指定该机任务名 `facetwork-xinru2`，三台 dist 的 sha256 前 16 位核到都是 `04e961ca65672fac`。
- live 取证（`fleet-multinode-v4`，`execution.nodes` 三台 + `maxParallel: 3`）：
  - 先 `facet goal quarantine --node win-admin --seconds 900 --reason "live proof: drain admin out of v4 pool"`
    把 `win-admin` 隔离；`goal quarantine --list` 列出该行（`failures:1`，`quarantinedUntil` 约 15 分钟后）。
  - 声明 goal 后首个 pass 只开 **2** 轮（健康池 2 台，槽位按健康机数封顶）：r1 `c-fact-fn` →
    `win-xinru2-acp`，r2 `c-hypot-fn` → `win-xinru3`，r3 没有提前开。
  - r1 交付 `d86c901 facet-work(win-xinru2-acp)` → 合并 `b6ba073`，r2 交付 `c5a4f98 facet-work(win-xinru3)`
    → 合并 `fedddbd`，两轮各 `ci_green` `verified` 后空出一个槽位，r3 `c-isprime-fn` 才开，落到
    `win-xinru2-acp`（健康池里轮转，仍未用 `win-admin`），交付 `92c0350` → 合并 `159251e`，`ci_green`。
  - `goal status --goal fleet-multinode-v4`：`status: completed`（`candidates_exhausted`），
    `rounds[]` 三轮 `verified`、`node` 依次 `win-xinru2-acp` / `win-xinru3` / `win-xinru2-acp`（无 `win-admin`），
    期间 `nodeQuarantine` 一直可见 `win-admin` 那一行；PG `goal_rounds.execution->>'node'` 与
    `goal_node_quarantines` 表一致。中央仓库 `node --test` **100/100** 全绿，`src/` 新增 `factorial.mjs`、
    `hypot.mjs`、`isprime.mjs` 及对应测试。
- live 取证（隔离到期自动回归，`fleet-multinode-v5`，同三台池 `maxParallel:3`、单候选 `c-fib-fn`）：
  - 隔离窗口（`quarantined_until` 约 00:10:40Z）过后 `facet goal quarantine --list` 返回 `count:0`（过期行
    不再出现在活跃列表里，DB 行仍在）。
  - 声明 v5 后首轮重新落回 `win-admin`（`goal status` 的 `rounds[0].node=win-admin`，`nodeQuarantine` 为空），
    交付 `1cd5f0c facet-work(win-admin)` → 合并 `105403e`，`ci_green` `verified`，goal `completed`，中央
    `node --test` **103/103** 全绿。
- 复盘：自动写入隔离（`infra_failed` → `node_failover` → `node_quarantined`）与 `ci_green` 自动解除由
  单测 + PG 集成用例覆盖；live 里用运维命令 `goal quarantine` 造出隔离态来验调度侧跳过与可见面，
  没有刻意把一台真机弄坏。

## 第十四轮：同 scope 候选串行化（并行轮次不再撞同一批文件）

- 缺口：`candidate.scope` 之前只作为卡里的「允许改动范围（建议）」提示给 agent，调度器不看。同 goal 并行时
  两个声明改同一文件的候选会在同一基线上同时开轮，先合并的那个赢，后交付的分支必然 `MERGE_CONFLICT` →
  `local_attempt_failed` 吃掉一个 attempt、白跑一整轮 LLM（`maxLocalAttemptsPerRound` 用尽就直接暂停 goal）。
- 改动（`lib/goal-loop.js`）：
  - 新增 `candidateScopePaths` / `scopesOverlap` / `scopeConflictWith`：scope 条目归一化（去 `./`、反斜杠
    转 `/`、去尾 `/`、小写、glob 取目录前缀、`.` 视为空），两条目「相等 / 一方是另一方的目录前缀」即重叠。
  - `decideNextAction` 在已有在途轮时按 scope 过滤 ranked：与在途候选 scope 冲突的候选不进槽（`scopeBlocked`
    列出生效的 `candidateId` / `blockedBy` / `roundId`），**不冲突的候选照常填满剩余并行槽**；只剩冲突候选
    时返回 `wait_round`（`reason: "scope_conflict"`）等在途轮结束，而不是把同 scope 的塞进空槽。
  - `lib/goal-loop-controller.js` 的 `tickGoal` 透传 `scopeBlocked`（起轮与 `wait_round` 都带）；drive 循环的
    `waiting_parallel_slots` 记录在 scope 冲突时给出 `reason: "scope_conflict"` 与 `scopeBlocked`。
  - 测试：`lib/goal-loop.test.mjs` 新增 1 例（归一化、目录/glob 重叠、不冲突候选仍并行、只剩冲突候选时
    `wait_round:scope_conflict`、在途轮 `ci_green` 后第二个开始）；`test/facet-goal-loop-drive-pg.test.mjs`
    新增 1 例（真 PG `tickGoal`：r1 开后第二次 tick 返回 `wait_round:scope_conflict` 且只 1 个轮次行，r1
    `ci_green` 后才开出 r2）；6 套合计 **69/69**（drive-pg 24/24）。
- 上线：bundle `8ae07ddb1f80f611`（4609.2 KiB）重启控制器（leader `Bruces-Mac-75.local-2044`），三台 Windows
  铺同版：`win-admin` 26656、`win-xinru2-acp` 7640、`win-xinru3` 9240（三台 `dist/facet.js` sha 核对一致）。
- live 取证（`fleet-scope-v6`，三台池 + `maxParallel:3`，两个候选 `c-pal-a` / `c-pal-b` 都声明
  `scope: ["src/pal.mjs", "test/pal.test.mjs"]`）：
  - 声明后 45s、r1 仍在跑时 `goal status` 只有 1 轮（r1 `c-pal-a` @ `win-admin`），3 个槽位、3 台机器空着
    也没开 r2。
  - PG `goal_rounds`：r1 `created_at` 08:21:18 → `finished_at` 08:22:36（`verified`），r2 `c-pal-b`
    `created_at` 08:22:36（与 r1 完成同一秒）→ `finished_at` 08:24:01（`verified`），两轮
    `local_attempts` 均为 1（零 `MERGE_CONFLICT`、零重试）。
  - 交付：r1 `2ed3314 facet-work(win-admin)` → 合并 `df1bae9`；r2 `58866ab facet-work(win-xinru2-acp)` →
    合并 `2576c03`；中央 `src/pal.mjs` 同时含 `isPalindrome` 与 `palindromeList`，中央 `node --test`
    **106/106** 全绿。

## 第十五轮：goal 收尾归档（`archived` 状态 + `facet goal archive`）

- 缺口：账本里 12-29 的测试 goal（多数钉在已消失的机器上、或 0 候选的 smoke goal）永远停在 `paused`，
  `goal continue --all` 每次巡检都要重新扫一遍，而 CLI 只有 `deleteGoal`（级联删 rounds）——要退役只能毁证据。
- 改动：
  - `lib/goal-loop-store.js`：status 约束放宽为 `active|paused|completed|archived`，DDL 里带
    `DROP CONSTRAINT IF EXISTS goal_loops_status_check` + `ADD CONSTRAINT`，既有库跟着迁移；
    `listGoals({includeArchived})` 在不指定 status 且不要求归档时加 `status <> 'archived'`。
  - `lib/goal-loop-controller.js`：新增 `archiveGoal({goalId, note, reason})`——`archived` 幂等返回
    `alreadyArchived`；`active` 抛 `GOAL_ARCHIVE_ACTIVE`（必须先 pause，避免把还在占机器的轮次静默丢弃）；
    归档时写 `decision{action:"archived", fromStatus, fromPauseReason, stats}`、`completedAt` 保留原值或置当前，
    rounds / events 一律不动；`listGoalSummaries({includeArchived})` 透传。
  - `facet/cli/goal-commands.mjs`：新增 `facet goal archive --goal <id> [--note <text>] [--reason <text>]`，
    `goal list --all` 才显示归档项（默认隐藏），usage 与 `allowedCmds` 同步。
  - 测试：drive PG 新增 1 例（active 拒绝归档 → pause → archive 写 `decision.fromStatus=paused` → 视图仍有
    1 个 paused round 且 `tickGoal` 返回 `idle` → 二次 archive 幂等 → `resume` 报 `GOAL_NOT_PAUSED` →
    默认 list 不含、`includeArchived` 含）；6 套 **70/70**（drive-pg 25/25）。
- 顺带修掉一个真缺陷（外部 tick 模式下额度重排把轮次卡死）：控制器是「外部 tick」驱动——轮次卡由节点自己的
  `work up` 领卡执行，控制器只轮询。内核把撞额度的卡重排成 `pending + nextAt` 后，原来那段「取消重排卡、按
  `harness_blocked` 记等待」的逻辑被写在 `autoExecute`/`runNow` 分支里，外部模式下根本不会执行，于是轮次
  停在 `local_converging`、`goal status` 一片空白。实测 `fleet-xinru3-v3` resume 后 r2 连续 30 个 tick 都是
  `waiting_work pending`、零事件，卡片的 `nextAt` 是额度重置日 `2027-01-06T15:43Z`（约 6.6 天后）。
  改动：把该结算逻辑移出 `runNow` 门（`lib/goal-loop-work-adapter.js`），外部模式同样取消重排卡并落到既有的
  `harness_blocked` 分支（`retryAfterMs = failureRetryAt - now`，因此 5 天重置就等到重置，不再空转 30s）。
  上线后同一轮立刻落 `harness_blocked`：`retryable: true`、`failureClass: quota_exhausted`、
  `retryAfterMs: 571888544`、`harnessRetries: 1`、`localAttempts` 仍为 1、`nextTaskId` 为 `…-h1`，
  `goal status` 的 r2 `lastEvent` 变成 `harness_blocked`。
- 上线：bundle `02d1b8468f81abeb`（4611.3 KiB）重启控制器（leader `Bruces-Mac-75.local-90697`），三台 Windows
  同版：`win-admin` 8140、`win-xinru2-acp` 1716、`win-xinru3` 8156。
- live 取证（归档本身）：
  - `fleet-cli-smoke-1798552682`（0 候选 smoke）：`goal archive` → `status=archived`、
    `decision.action=archived`、`decision.reason="archived: …"`、`decision.fromStatus=paused`；
    再 archive 一次返回 `alreadyArchived=true`（`archivedAt` 不变）；`goal resume` 报
    `GOAL_NOT_PAUSED`（"状态为 archived，只有 paused 才能 resume"）；默认 `goal list --space tide` 不出现，
    `--all` 出现，`--status archived` 只列它。
  - 退役 4 个钉在已消失机器上的 paused goal：`fleet-xinru2-v3`（`win-xinru2` dsh 节点，已 stale）、
    `fleet-chengsi-v5/v6/v7`（`win-chengsi` 不再上报），四者 `fromStatus=paused` 全部 `archived`。
  - `fleet-xinru3-v3` 先 `resume` 让控制器真跑 r2（额度撞墙→上面那个缺陷，修完落 `harness_blocked`），
    再验证 `goal archive` 对 `active` 的拒绝（退出码 1、`GOAL_ARCHIVE_ACTIVE`），然后 `pause`→`archive`：
    `fromStatus=paused`、`fromPauseReason=operator_paused`、`stats.totalRounds=2`，归档后 `goal status` 仍能读出
    r1 `cancelled(cancelled_on_resume)` 与 r2 `paused`（`node=win-xinru3`）——证据一条没丢。
  - 账本收敛：`goal list --space tide` 29 条全是 completed、`--all` 36 条含 7 条 archived、
    `goal continue --all` 扫描 0 个（此前每次巡检都要重扫那批 12-29 的 paused 测试 goal）。
  - 归档后管线仍然能跑：`fleet-archive-v7`（`execution.node=win-admin`，候选写 `src/parity.mjs` +
    `test/parity.test.mjs`）由控制器自动跑完 r1 → 交付 `11b7fda facet-work(win-admin)` → 合并 `f16569d`，
    中央 `node --test` **116/116**；随后把这个 completed goal 也 `archive`（`fromStatus=completed`、
    `completedAt` 保留、`verifiedRounds=1`），归档后视图仍可读 r1 `verified@win-admin ci_green`。

### 第十六轮补记（bundle `205e526cebbc21c4`）：全部主机停用时的选机 + failover 停用表判定

A 段落地的隔离在双机池上暴露出两个相互叠加的缺陷。第一，`planNodeFailover` 里写的是 `quarantined instanceof Set`，而 `loadQuarantinedNodes` 此时已经改成返回 `Map`，于是停用表被判空、失败转移照样挑中已停用的机器；判定改为「只要带 `has()` 就当作停用表」（`typeof quarantined.has === "function"`），Map 与用旧 Set 都成立。第二，池内**全部**主机都在停用时，旧回退直接按池顺序取第一个，结果是十分钟后恢复的 win-admin 与六天后恢复的 win-xinru3 之间永远选后者：`goalRoundNode` 改为按 `quarantinedUntil` 升序挑"最早恢复"的那台，无到期信息的纯 Set 保持原池顺序。

live 取证（bundle `205e526cebbc21c4`，控制器重启后 leader `Bruces-Mac-75.local-*`）：`fleet-quota-pool-v2` 在 win-admin 的 10 分钟 infra 停用期内起跑，按旧回退落到额度已枯竭（停用到 2027-01-06T15:43Z）的 win-xinru3，取证价值即在此，故 `pause` 退役并在 note 中写明；随后 `fleet-quota-pool-v3`（同契约，池 `["win-xinru3","win-admin"]`）r1 直接落在 **win-admin**，提交 `181a8df`（`src/quota-pool-probe.mjs` + `test/quota-pool-probe.test.mjs`）由中央合并为 `cc66031`，中央 `node --test` 由 116 涨到 **127/127**。停用表中的 win-xinru3 全程未被拨号，取整段时间内 `work show` 无新任务。

边界：`205e526cebbc21c4` 是三台 Windows（win-admin 26972 / win-xinru2-acp 8164 / win-xinru3 10096）统一铺开的版本，与 `3cc159989e` 同源；测试 6 套 74/74 串行。

## 第十七轮：账本连接自愈 + 节点退役（bundle `bd0c4319410a3c8f`）

第十六轮取证完的第二天，win-admin 的 `work up` 进程活着却不心跳：日志里每 30 秒一条 `PG_CONNECTION pg connection is closed`，连续二十多分钟，节点登记被算成 `stale`，而调度器的托管视角只看到「任务 Running」，不会重启它。两条结论：**节点必须自己重连账本；登记表必须能退役死节点。**

改动一（`packages/facet-kernel/src/pg-wire.js`）：`isClosed()` 暴露关闭态；「请求还没发出就已知连接关闭」标 `reason: "closed_before_send"`，这类请求可安全重放，其余（发出后失败/超时）不标，避免重放一条可能已提交的写。

改动二（`packages/facet-kernel/src/pg-wire-worker.js`）：socket 级失败（ECONNRESET/EPIPE/ETIMEDOUT/… 与 "connection closed"）统一归一为 `PG_CONNECTION`；不再把 errno 原样透出（曾以未处理 `ECONNRESET` 逃逸）。

改动三（`packages/facet-kernel/src/work-store.js`，postgres 后端）：连接与自愈归 store 所有——`bootClient` 负责连接 + `search_path` + 建表 + 放置闸触发器；`ensureOpen()` 在发现关闭/上次失败时重开并重放 `search_path`；`call()` 只对 `closed_before_send` 直接重放，其余连接类错误标记待重开、让下一调用自愈；新增 `store.connection()` 报 `{reconnects, lastReconnectAt, open}`。

改动四（`packages/facet-kernel/src/work-store.js` 四后端 + `work.js` + `facet/cli/work-commands.mjs`）：登记表能退役——`deleteNode`（memory/sqlite/jsonl/postgres，jsonl 回放新增 `node.remove`）；`engine.retireNodes({nodeId|stale, dryRun})` 选定目标、**拒绝删除仍持有未过期 task/tick 租约的节点**（放置闸要读这一行）；CLI `facet work nodes --prune-stale | --retire <id> [--dry-run]`。

**铺包缺口（本轮暴露的真问题）**：`facet.js` 只是入口，`dist/` 里还有 `pg-wire-worker.js`、`pg-sync-worker.js` 与 json/schema/guides，运行时用 `new URL("./pg-wire-worker.js", import.meta.url)` 解析。此前铺包只覆盖 `facet.js`，节点上的 worker 一直是 08:18 那版——于是 facet.js 里的重连逻辑在包内、实际跑的 worker 还是旧的，第一次杀连接实测仍报 `PG_ERROR pg connection is closed`。改为整目录铺：`tar -czf dist-<sha>.tgz dist` → scp → 远端 `tar -xzf … -C <pkg>` → 重启任务；脚本固化在 `scripts/windows-rollout-dist.ps1`（占位 `__SHA__/__PKG__/__TASK__`，且不能带 `param()`——远端是 `-EncodedCommand`，带 param 会静默无输出、什么都不做）。

live 取证（`bd0c4319410a3c8f`，三台整包铺开后）：
- 自愈：10:19 之后 `SELECT pg_terminate_backend` 杀掉 win-admin 的账本后端（pid 93700）→ 下一 tick 记 `PG_CONNECTION pg connection is closed`（唯一一次）→ **同进程 28304 在 10:20:16 带着新后端 pid 11835 恢复**，心跳推进到 10:20:45；期间没有重启任务、没有换进程。
- 退役：`work nodes --prune-stale --dry-run` 列出 8 个 stale（`mac-content-2/-b/-c`、`mac-fleet-cli-smoke`、`mac-mainagent-smoke`、`mac-quota-live`、`win-chengsi`、`win-xinru2`），真跑后登记表 13 → **5 行全 online**（`mac-content`、`mac-steward-duty`、`win-admin`、`win-xinru2-acp`、`win-xinru3`），无租约冲突。

测试：新增 `test/facet-work-node-retire.test.mjs`（stale 退役/在线保留/dryRun 不删/持租约拒删，memory+sqlite+jsonl）；`test/facet-work-store.test.mjs` 新增真实 PG「杀掉自己的后端 → 下一次调用自愈」用例（16/16）；连同既有六套串行 **105/105**（含 placement 两套）。

## 第十六轮：额度停摆按「节点停用」+ 未到期的 harness 等待不再重发卡

动机：`win-xinru3` 的豆包账号额度耗尽到 `2027-01-06T15:43Z`，旧行为只把**这一轮**记成 `harness_blocked`：
- 并行槽位仍按节点数算，其它 goal 照样往这台死机器上排；
- 更像真缺陷的是：控制器每次巡检都按 `harnessRetries` 推导下一张卡，于是每 ~60s 就在同一个空账号上重新起一次 ACP 会话
  （实测 h1→h8 连撞 8 次，没人看就一直撞下去），`retryAfterMs` 写进事件却没人遵守。

改动（`lib/goal-loop-work-adapter.js`）：
1. `QUOTA_NODE_PARK_MIN_MS = 10 * 60 * 1000`。落 `harness_blocked` 之后，若 `failureClass=quota_exhausted`
   且本轮 `retryAfterMs` 达到这个门槛，用 `store.quarantineNode` 把 `round.execution.node` 停用到 `now+retryAfterMs`，
   `reason` 记 `quota_exhausted: …`，事件 `node_quarantined`，并加进本轮 drive 的隔离集合（同一次 pass 里池化 goal 就会换机）。
   短冷却（30s 级）照旧只挡这一轮：为一次抖动把机器停掉只会让账本抖动。
2. `driveGoal` 在动 work 之前先看 open round 的 `harnessBlocked`：`at + retryAfterMs` 还没到就让这一轮
   `waiting_harness`（`deferred:true`、带 `retryAt`）并跳过，不再推导下一张卡、不再起会话；池化 goal 的空槽位照旧由其它轮填。
   这个记录由下一次真跑的 `local_green`/`local_attempt_failed` 清掉，不会永久粘住。

测试：`test/facet-goal-loop-drive-pg.test.mjs` 新增一例（PG，6 套 **72/72**，串行跑；并发跑时该文件里两个 spawn-CLI 用例会互抢 PG 状态而假红）：
长冷却（20min）→ 节点进隔离表且 `until-T0 >= 10min`、`reason` 含 `quota_exhausted`、事件 `node_quarantined`；
池化 goal `nodes:["node-quota","node-healthy"]` 解析到 `node-healthy`，`clearNodeQuarantine` 后回到 `node-quota`；
同一 goal 在 `T0+1s` 再 drive 一次：没有 `declare_work`、没开会话、只报 `deferred` 的 `waiting_harness` 且 `retryAt` 在；
到 `T0+21min` 才开始重试；5ms 短冷却不写隔离行。

live 取证（bundle `205e526cebbc21c4`，4680.4 KiB；控制器 leader `Bruces-Mac-75.local-43005`；三台 Windows 同名 sha：
win-admin 25056 / win-xinru2-acp 7076 / win-xinru3 7284）：
- 声明探针 goal `fleet-quota-park-v1`（`execution.node=win-xinru3`，候选写 `src/quota-park-probe.mjs`），控制器自动起 r1：
  ACP 会话拿到「免费额度已用完」，落 `harness_blocked`（`failureClass=quota_exhausted`、`retryAfterMs=570618774`≈6.6 天）；
  同一 pass 即把 `win-xinru3` 写进隔离表：`quarantined_until=1799250180272` = **2027-01-06T15:43:00.272Z**（正好等于额度重置时刻），
  事件 `node_quarantined`（`reason=quota_exhausted`）；
- 修前实测的浪费：`h1…h8` 共 8 次空会话（`failures=8`），说明「不遵守 retryAfterMs」确实在真机上发生过；
- 铺 `205e526cebbc21c4` 并重启控制器后，连续三个 tick 全部是 `waiting_harness`（无 `taskId`、无 `waiting_work`），
  `work show …-h9` 不存在 → 不再重发卡、不再开会话；`facet goal quarantine --list` 仍报 `win-xinru3` 停用到 `2027-01-06T15:43Z`；
- 探针 goal 取证完 `goal pause`（`operator_paused`，note 写明原因），避免额度恢复那天它自动往中央仓加探针文件；
  隔离行保留——这正是「这台机器在额度恢复前不进池」的生产状态。

## 第十八轮：主机停用时不再空转（bundle `2e0f5fc56e12aab4`）

第十六轮把「额度停摆」变成**节点停用**（`goal_node_quarantines`），`goalRoundNode` 也会在池内全停时按最早恢复挑一台——但挑出来之后 `driveGoal` 照样 `start_round` + `declare_work`，卡被停用中的节点（在线、`work up` 活着）领走并再起一次 ACP 会话；定点 goal（`execution.node=win-xinru3`）新建轮次同样立刻在停用机上发卡。停用表只影响「选哪台」，没影响「要不要现在发」。

改动（`lib/goal-loop-work-adapter.js`）：
1. `loadQuarantinedNodes` 改为基于 `loadQuarantineDetails(store, nowMs)`（返回 `{until, reason}` 两张 Map），驱动过程手里同时有到期时刻与停用原因。
2. **闸门 A（池全停不启新轮）**：`!open` 且配置了 `nodes` 池时先算健康机；为空则记 `waiting_all_hosts_parked`（`deferred:true`、`nodes:[{node, quarantinedUntil, reason}]`、`nextNode` = 最早恢复的那台、`retryAt`/`retryAfterMs`、`note`）并 `break`——不 `start_round`、不 `declare_work`、不开会话。
3. **闸门 B（轮次所属机停用不发卡）**：`local_converging` 段开头，`roundHost && quarantinedNodes.has(roundHost) && !ignoreHarnessWait` 时把该轮记进 `waitedRounds`、记 `waiting_node_parked`（`roundId`/`roundNumber`/`node`/`quarantinedUntil`/`retryAt`/`retryAfterMs`/`quarantineReason`/`deferred:true`）并 `continue`——轮可以开，卡不发。
4. `--force`（`ignoreHarnessWait`）是唯一越过入口：显式操作者覆盖才发卡。
5. `lib/fleet-controller.js` 的 waiting 归类列表加入 `waiting_node_parked`、`waiting_all_hosts_parked`（顺手去掉重复的 `waiting_harness`），控制器 tick 的 `waiting` 计数与 `events[].action` 直读这两个名。

测试（`test/facet-goal-loop-drive-pg.test.mjs`，真实 PG）：新增两例——「池内两台全停 → `waiting_all_hosts_parked`（`nextNode`=10 分钟恢复那台而非 6 天那台、`retryAt` 匹配）、`rounds` 为空、无卡；11 分钟后 `node-p2` 恢复则 r1 落 `node-p2` 并发卡」；「定点到停用机 → `start_round` 后只记 `waiting_node_parked`（`node`/`retryAt`/`quarantineReason` 齐）、无 `declare_work`、`work get` 为 null；`clearNodeQuarantine` 后同一轮发卡；`ignoreHarnessWait:true` 直接越过」。顺带删掉该文件头部早先脚本编辑残留的孤儿块（15 行、含未闭合的 `createSessionHarnessExecutor` 片段，`b7faf19e9a` 带入；此前被 `node --test` 容忍成无害顶层代码）。10 套串行 **107/107**（原 105 + 2）。

live 取证（bundle `2e0f5fc56e12aab4`，4737.8 KiB；整包 `dist-2e0f5fc56e12aab4.tgz` 铺三台节点——win-admin `TASK=Running SHA=2e0f5fc56e12aab4 WORKER_MTIME=10:57:10 PROC=28488`、win-xinru2-acp `PROC=2280`、win-xinru3 `PROC=6556`；控制器 `launchctl kickstart -k` 重启后 leader `Bruces-Mac-75.local-8582`，cycle 2 于 02:58:39Z 正常）：
- **场景 A（池内全停不启新轮）**：03:00:00Z `goal quarantine --node win-admin --seconds 240`（`quarantinedUntil=03:03:59.364Z`，`failures=3`）后声明 `fleet-park-all-v1`（`execution.nodes=["win-xinru3","win-admin"]`、`maxParallel:1`，候选 `src/park-gate-probe.mjs`+测试，`localCommand=ciCommand="node --test"`）。控制器 cycle 8 / 9 / 10 / 13（03:00:14Z–03:01:51Z）连续四个 tick 记的 action 全是 `waiting_all_hosts_parked`（`totals.waiting` 1→2→3），`goal status` `rounds: []`、`totalRounds:0`，`work list` 无 `goal-fleet-park-all-v1-*` 卡；`goal_node_quarantines` 两行（`win-xinru3` → 2027-01-06T15:43Z，`win-admin` → 03:03:59Z）。
- **停用到期自动恢复**：停用过期后首个真正驱动的 pass（轮次 `fleet-park-all-v1:r1` `created_at=03:04:50.704Z`）在 `win-admin` 起轮、发卡 `goal-fleet-park-all-v1-r1-a1-c0`、win-admin 领卡跑完 `state=committed runs=1`（交付 `52f1ee3`：`src/park-gate-probe.mjs` 59 行 + `test/park-gate-probe.test.mjs` 159 行）→ 中央合并 `6493a88`；goal `completed`（`candidates_exhausted`）、r1 `verified`；中央仓 `node --test` **143/143**。闸门没把 goal 卡死，也没在停用期发卡。
- **场景 B（定点停用机不发卡）**：声明 `fleet-park-pin-v1`（`execution.node="win-xinru3"`，候选 `src/park-pin-probe.mjs`）。控制器 cycle 12 起每个 tick 记 `waiting_node_parked`（`roundId:"fleet-park-pin-v1:r1"`）；`goal_rounds` 该行 `status=local_converging`、`execution.node="win-xinru3"`、无 `workTaskId`、`events:[]`，`work list` 无 `goal-fleet-park-pin-v1-*` 卡——轮开了但没发卡、没拨号。取证完 `goal pause --goal fleet-park-pin-v1`（`operator_paused`，note 写明），避免 2027-01-06 额度恢复那天它自动往中央仓提交探针文件；`win-xinru3` 的隔离行保留为生产状态。
- 观察：`goal status` 里的 `nextAction` 是不看停用表的纯 tick 结论（仍写 `start_round`），实际把关在 `driveGoal`（控制器走的路径）；要看停用期真实决策看控制器 tick 的 `events[].action` 或 `goal drive` 输出。

## 第十九轮：宿主离线（心跳 stale）不再空转 + 未发卡轮次自动换机（bundle `a2effcf71cdc282d`）

第十八轮处理的是**逻辑停用**（`goal_node_quarantines`），但节点进程挂了/机器掉线/任务被停时，`work_nodes` 的心跳过期（`staleAfterMs=180000`，默认 3 分钟）没有任何闸门——`requires.node` 钉在 `roundHost` 的卡会永远 `pending`、轮次永远 `waiting_work`，不发失败事件也不提示；池化 goal 轮转落到离线机照样 `start_round` + `declare_work`；池内全离线也照常起轮。

改动（`lib/goal-loop-work-adapter.js` + `lib/fleet-controller.js`）：
1. 新增 `loadNodeLiveness(workEngine, nowMs)`：从 `workEngine.nodes({now})` 取 `nodeId → "online" | "stale"` 的 Map；引擎没有 `nodes()` 或账本里根本没有节点行时返回 `null`（不可判 = 不拦，旧内存/单测引擎向下兼容）。顺手把误挂在 `loadQuarantineDetails` 上方的 `driveGoal` JSDoc 移回原位。
2. `driveGoal` 内新增 `isHostOffline(node)`、`offlineNodes`、`unplaceableNodes = 隔离 ∪ 离线`（离线机不写 quarantine 行，只作为「现在不可放置」参与换机）；`healthyNodes` 过滤条件加 `!isHostOffline(n)`。
3. **闸门 A（池内无可放置机不启新轮）**：`healthyNow = config.nodes 里既不隔离也不离线的`；为空且存在离线机 → 记 `waiting_all_hosts_offline`（`deferred:true`、`nodes:[{node,nodeStatus,quarantinedUntil,reason}]`、`nextNode`/`retryAt`/`retryAfterMs`= 最早恢复的停用机的时刻或 null、`note`）并 break——不 `start_round`、不 `declare_work`；若纯粹是隔离停用则仍记 `waiting_all_hosts_parked`。
4. **闸门 B2（未发卡轮次的宿主离线 → 自动换机）**：`local_converging` 段、`roundHost && isHostOffline(roundHost) && !ignoreHarnessWait && !resolvedTask?.task` 时：`planNodeFailover(config, open, "node_offline", "node X heartbeat stale", unplaceableNodes)`——成功则记 `node_failover` 事件（`fromNode`/`node`/`nodeTried`/`failures`，`failureClass:"node_offline"`，note 写明 heartbeat stale）并记 tick 事件 `{action:"node_failover", reason:"node_offline"}` 后 `continue`（同一 pass 下一轮把卡发到新机）；无健康机可换则记 `waiting_node_offline`（`roundId`/`roundNumber`/`node`/`nodeStatus:"stale"`/`deferred:true`）+ `waitedRounds.add` + `continue`。**已有卡的轮次**（`resolvedTask.task` 存在，卡已在离线机上 pending）不走此闸门——卡可能已被领走，交给既有 wait/failover 路径。
5. `planNodeFailover` 允许的 `failureClass` 从 `infra_failed | quota_exhausted` 扩为 `infra_failed | quota_exhausted | node_offline`。
6. `lib/fleet-controller.js` 的 waiting 归类列表补 `waiting_node_offline`、`waiting_all_hosts_offline`。

测试（`test/facet-goal-loop-drive-pg.test.mjs` 末尾，真实 PG）新增 2 例：①「池内全离线 → 延迟、再切到在线机」：两台 `heartbeatAt=T0-1h` 的 stale 节点 → `waiting_all_hosts_offline`（`deferred:true`、`retryAt:null`、`nodeStatus:"stale"`、`rounds:0`、无卡）；把 `node-o2` 心跳续上再 `drive(T0+5000)` → `node_failover`（`from node-o1` → `node-o2`，`reason:"node_offline"`）+ `declare_work`，`round.execution.node=win-xinru2/o2`、`card.requires.node=o2`，隔离表仍为空。②「定点到离线机 → 等心跳回来再发卡，`--force` 越过」：`node-pinoff` stale → `start_round` 后只记 `waiting_node_offline`（`deferred:true`、`nodeStatus:"stale"`）、无 `declare_work`、无卡；续心跳后同一轮 `declare_work`；另一 goal 带 `ignoreHarnessWait:true` 直接 `declare_work`、无 `waiting_node_offline`。10 套串行 **109/109**（107 + 2）。

live 取证（bundle `a2effcf71cdc282d`，4739.7 KiB；整包 `dist-a2effcf71cdc282d.tgz` 铺三台节点——win-admin `PROC=26560`、win-xinru2-acp `PROC=6356`、win-xinru3 `PROC=3848`，`TASK=Running SHA=a2effcf71cdc282d`；控制器 `launchctl kickstart -k` 后 leader `Bruces-Mac-75.local-91218`，cycle 2 于 03:59:05Z 正常）。取证手法：在 win-xinru2-acp 上 `Stop-ScheduledTask facetwork-xinru2` 并杀掉 `work up` 进程（03:59:22Z，`STOPPED=Ready WORKPIDS=`），等它心跳过期（`staleAfterMs=180000`，04:02:33Z `work nodes` 显示 `win-xinru2-acp stale hbAgoMs 201799`），再声明三个 goal（04:02:37Z）：
- **场景 A（池内全离线不启轮）**：`fleet-offline-all-v1`（`execution.nodes=["win-xinru2-acp","win-xinru3"]`：xinru2 离线 + xinru3 额度停用到 2027-01-06T15:43Z）。控制器 cycle 17–31（04:02:51Z–04:06:34Z，停用期内 + 离线期内共 15 个 tick）每 tick 都记 `waiting_all_hosts_offline`，`goal status` 04:06:48Z 时 `rounds: []`、`stats.totalRounds:0`，`work list` 无 `goal-fleet-offline-all-v1-*` 卡。
- **场景 B（未发卡轮次宿主离线 → 自动换机并真交付）**：`fleet-offline-failover-v1`（`execution.nodes=["win-xinru2-acp","win-admin"]`，r1 轮转本应落 xinru2）。04:02:51.725Z 同一格记 `node_failover` 轮事件（`fromNode:"win-xinru2-acp"`、`node:"win-admin"`、`nodeTried:["win-xinru2-acp"]`、`failures:[{node:"win-xinru2-acp", failureClass:"node_offline", detail:"node win-xinru2-acp heartbeat stale"}]`），同一格发卡 `goal-fleet-offline-failover-v1-r1-a1-c0`，卡 prompt 的「此前事件」里写明 `[node_failover] node win-xinru2-acp is offline (heartbeat stale); round … moves to win-admin`；win-admin 领卡 → `local_green` 04:05:31.980Z → `ci_green` 04:05:33.026Z → 交付 `5edd47f` → 中央合并 `32c7cdf`，r1 `verified@win-admin`、goal `completed`；`goal quarantine --list` 始终只有 `win-xinru3` 一行，离线机没被写停用行。
- **场景 C（定点离线机只开轮不发卡，心跳恢复后自动发同一轮）**：`fleet-offline-pin-v1`（`execution.node="win-xinru2-acp"`，`maxRounds:2`）。cycle 17–31 每 tick 记 `waiting_node_offline`；`goal status` 04:06:48Z：`r1 local_converging @win-xinru2-acp`、`workTaskId:null`、无事件、`work list` 无卡。04:06:58Z 重新 `Start-ScheduledTask -TaskName facetwork-xinru2`（`STATE=Running WORKPIDS=10372`）；04:07:24Z 心跳回来 `work nodes` 三台全 online（win-admin 26560 / win-xinru2-acp **10372** / win-xinru3 3848），控制器 cycle 32 起自动在同一轮 r1 发卡 `goal-fleet-offline-pin-v1-r1-a1-c0`（`requires.node=win-xinru2-acp`）→ xinru2 领卡 → `local_green` 04:12:49.250Z → `ci_green` 04:12:50.303Z → 交付 `b513a0c` → 合并 `5fee6fe`，r1 `verified@win-xinru2-acp`、goal `completed`。
- **场景 A 续（同一台机器恢复后自动进池起轮交付）**：心跳恢复后 cycle 32/33 在 `win-xinru2-acp` 起 `fleet-offline-all-v1:r1` 并发卡 `goal-fleet-offline-all-v1-r1-a1-c0`（04:07:06Z 建轮）。这一轮在 xinru2 上撞了两次 ACP 瞬时错误：04:17:10.528Z `harness_blocked`（`failureClass:"infra_failed"`、`stopReason 'unknown' is not a successful end`、`nextTaskId:…-h1`、`retryAfterMs:30000`）→ 04:20:44.261Z `-h1` `local_attempt_failed`（`agent_failed`、`ACP session/prompt Internal error`）→ 换 attempt `-a2` → 04:22:19.571Z `local_green` / 04:22:20.756Z `ci_green` → 交付 `79348ce` → 合并 `c6e7d09`，r1 `verified@win-xinru2-acp`（`localAttempts:2`）、goal `completed`。三个 goal 全部自然 `completed`（`candidates_exhausted`），无需 `goal pause`；中央仓 `node --test` **219/219**（上轮 143 + 三份探针 76 个用例），`src/offline-{all,failover,pin}-probe.mjs` 都在。
- 观察：`goal status` 的 `nextAction` 仍是不看在线表的纯 tick 结论（`start_round`），离线闸门的实际判定在 `driveGoal`——看控制器 tick 的 `events[].action` 或 `goal drive` 输出。

## 边界

- 已开交付并真卡交付成功的节点是 `win-xinru3`、`win-xinru2-acp` 与 `win-admin`（换有额度账号后：首单 `ca1d1eb` + 三机并行一轮到 `772a2b2`，16/16；Fleet 控制器自动 Goal Loop 两轮到 `d94fb67`，18/18；三 goal 同轮并发到 `a32d83a`，21/21；铺新 bundle 后冒烟到 `19362f0`，22/22；修三个 round 层缺陷后精确占位复现到 `e634e50`，27/27；三台铺 `5dfe7634` 后冒烟到 `a371fa6`，30/30；三机并行 `v6/v9` 到 `05f3dee`，44/44；铺 `57f617ce` 后冒烟到 `702d68a`，46/46）。
  三台 Windows 节点与**控制器**现同版 `a2effcf71cdc282d`（含第十七轮账本连接自愈/节点退役/整包铺包、第十八轮停用闸门 `waiting_all_hosts_parked`/`waiting_node_parked` 与第十九轮离线闸门 `waiting_all_hosts_offline`/`waiting_node_offline`/`node_failover(reason=node_offline)`；更早的 `205e526cebbc21c4` 含缺陷四~八、`execution.nodes` 多机节点池、轮次记录 `execution.node` 与 `goal status` 的 `rounds[]`、`execution.maxParallel` 同 goal 多轮并行、`node_failover` 坏机转移与在途轮活过预算、`goal_node_quarantines` 节点隔离与 `facet goal quarantine`、同 scope 候选并行串行化、`archived` 终态与 `facet goal archive` 退役、外部 tick 模式下额度重排落 `harness_blocked`、额度停摆按节点停用、`harness_blocked` 未到期不再重发卡），节点旧件备份为 `dist/facet.js.prev`（上一版缓存仍在 `C:/facet/cache/`）；
  但要注意：轮次卡的形状（缺陷四、五）与重试策略（缺陷七）由**控制器**里的 `facet goal drive` 决定，节点侧只负责领卡执行，所以改这些只需重建控制器 bundle（节点下次铺包时对齐即可）。
- 环境坑：`paas-tide-pump-wt` 会被外部同步循环周期性 `git reset --hard refs/remotes/gitee/main`（实测 15 分钟一次），未提交改动会被冲掉（本轮中途就把 adapter/test 回退过一次，表现为 8 个配额用例莫名全红）。
  所以改动一律先在 `paas-receipt-wt` 提交并推 gitee/main，再在 pump-wt `git fetch gitee && git reset --hard gitee/main` 后建包/测试。
  `win-admin` 的旧 CLI 账号是「近 7 天免费额度已用完，预计 1月5日 04:53 恢复」，该账号下发卡即 `quota_exhausted`、再发「继续」卡也是同一条提示；
  换账号后必须先 `doubao login` 再重接（重启）ACP 节点进程。
- 交付用的是共享沙箱仓 `fleet-sandbox.git`（项目名 `facet`），不是本仓库；它本来就是这条链的 origin。
- 合并是在 Mac 的临时克隆 `/tmp/fleet-sandbox-central` 里做的，验证的是 `integrateGitDelivery`
  这件能力本身；Goal Loop 驱动里的合并入口走的是同一个函数。
