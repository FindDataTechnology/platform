# 额度打满不是"做错了"：端到端验收（新内核铺到三台 ACP 节点 + 真卡复验）

`openspec/changes/quota-recovery-window` 的内核改动只进了仓里、没铺到节点，节点上跑的是旧的
`@finddatatechnology/facet` dist，所以真卡上一直看不到 `failureRetryAt`。这份记录讲清：新 dist
怎么出的、铺到了哪三台、真卡上看到了什么。

## 结论先行

| 节点 | 跑的 dist（facet.js sha256 前 12 位） | 2026-12-31 01:5x 心跳 | 备注 |
| --- | --- | --- | --- |
| `win-admin` | `173A3D5D46AE`（新） | 1s | 原 npm 装的 0.5.6（`DB742B2812BF`）已替换 |
| `win-xinru2-acp` | `173A3D5D46AE`（新） | 15s | pnpm `file:` 装法，换 tgz 重装 |
| `win-xinru3` | `173A3D5D46AE`（新） | 10s | 同上 |

真卡证据（**win-admin**，它的豆包账号正是额度耗尽的那台）：

```
work show win-admin-quota-rearm-1
  state          = pending               ← 不是 predicate_failed 永久判死
  failureClass   = quota_exhausted
  failureReason  = "quota notice in turn text: 免费额度已用完"
  failureRetryAt = 2027-01-04T20:53:00Z  ← 本地 2027-01-05 04:53，来自那 1191 字提示原文
  nextAt         = 2027-01-04T20:53:00Z  ← 卡自己排到恢复点
  quotaRearms    = 1                     ← 重排计数（上限 2）
  runs           = 1
```

同一批操作里的对照：**win-xinru3** 的豆包账号有额度，钉在它上面的真卡
`win-xinru3-quota-rearm-2` 走通了整条 ACP（`committed` / verdict pass，输出里贴回了
`10_1_0_13` 与 `administrator`）——说明新 dist 在成功路径上没问题，不是"把卡都改坏了"。

## 怎么出的包、怎么铺的

```bash
# 1) 出包（完整树，切在 main）
node scripts/build-facet-cli.mjs          # facet/cli/dist/facet.js 含 quota_rearm/quota_backoff/failureRetryAt
cd facet/cli && npm pack --pack-destination /tmp   # finddatatechnology-facet-0.5.6.tgz（sha256 04301a78…）

# 2) 铺（三台各自，按它原本的安装方式，不换工具）
#   xinru2 / xinru3：备份 C:/facet/cache/facet-0.5.6.tgz → scp 新 tgz → pnpm install --dir C:/facet/facet-app
#   win-admin：解包 tgz，把 package/dist/* 覆到 C:/facet/app/node_modules/@finddatatechnology/facet/dist/
# 3) 重启 facetwork 计划任务（只杀 `work up` 那两个 node，不杀 xinru2 的旧 fleet node）
```

铺完后三台 `Get-FileHash dist/facet.js` 都是 `173A3D5D46AE`（本地构建值），`facet --version`
回 `0.5.6`，`work nodes --space tide` 三台 online、心跳 ≤ 20s。

## 这一轮撞到的两个坑（值得记）

### 1. 卡的 `gitDelivery` 默认开着，但 xinru3 的项目目录没有 origin

第一张真卡（`win-xinru3-quota-rearm-1`）拿了 node 就被判 `agent_failed`，`failureReason` 是：

```
project '(local)' git delivery preparation failed: GIT_FETCH_FAILED: git fetch origin main failed (exit 128):
fatal: 'origin' does not appear to be a git repository
```

机制：`FACET_WORK_GIT_DELIVERY=1` 是从机器 User 级环境变量继承来的（旧 cdp 时代留下），
而 `win-xinru3` 上 `C:/facet/root`、`C:/facet/ws/facet` 都只是 `git init` 过的本地仓，`git remote -v` 为空。
所以**任何没显式关掉 gitDelivery 的卡，在这台机器上都会在起 ACP 之前就死**——这跟额度无关，
是这台的 git 交付前置没配好。

绕法（卡级开关，本就是给这种场景留的）：`input.gitDelivery: false`。第二张卡带上它就真跑进了 ACP。
**未动**：要不要给 xinru3 的项目目录配一个真 origin（gitee 或内网源）——那是环境口径，待定。

### 2. win-admin 装法不同，`npm install <tgz>` 报 `Invalid Version:`

win-admin 是 npm 装的（`C:\facet\app`，`dependencies: ^0.5.6`），换 tgz 时
`npm install C:\facet\root\facet-0.5.6.tgz` 报 `npm error Invalid Version:` 没进下去（它的
package.json 里还有 `allowScripts` 这类字段）。改用：系统 `tar.exe` 解开 tgz → 直接覆盖
`node_modules/@finddatatechnology/facet/dist/*` 与 `package.json` → 校验 hash。没有绕道改依赖。

（`tar.exe` 要用 `C:\Windows\System32\tar.exe`：PATH 里的 GNU tar 会把 `C:` 当远程主机名。）

## 循环卡的 `quota_backoff`（2026-12-31 02:10 补上真卡）

循环 cadence 的合法写法（`parseCadence` 的口径）：`{kind:"every", every:{number,unit}, anchor:<ISO>}`，
`anchor` 必填。下发的真卡 `win-admin-quota-backoff-1`（钉 `win-admin`，`every:{number:1,unit:"hour"}`）：

```
work show win-admin-quota-backoff-1
  state          = pending
  failureClass   = quota_exhausted
  failureRetryAt = 2027-01-04T20:53:00Z
  nextAt         = 2027-01-04T20:53:00Z   ← 不是 anchor+1h，而是被推到恢复时刻
  runs           = 1
  quotaRearms    = （未设）               ← 循环卡不吃一次性卡的 2 次重排配额
```

PG `fleet.work_records` 里 settle 条目（seq 2030）原文：

```json
{"taskId":"win-admin-quota-backoff-1","at":1798654195423,"state":"predicate_failed","nextAt":"2027-01-04T20:53:00.000Z","reason":"quota_backoff"}
```

对照同一批的 `quota_rearm`（seq 2015，`win-admin-quota-rearm-1`，一次性卡）与
`win-admin-quota-rearm-1` 的 `quotaRearms=1`：两条结算原因都已在真账本上出现。

## 第二轮铺包（2026-12-31 02:12–02:15）：补上 `fdd67786b0` 环境失败单独记账

第一轮铺的 `173A3D5D46AE` 建在 `1715ca054f` 上，不包含随后合入的 `fdd67786b0`（harness 没起来
不冒充验收不通过）。重新构建（`facet.js` sha256 前 12 位 `A3F21C0127AD`，tgz sha256 前 16 位
`1d5f066fc359ff4c`）后同样按各机原装法换包、重启：

- `win-xinru3` / `win-xinru2-acp`：旧 tgz 备份为 `C:/facet/cache/facet-0.5.6.prev-20261231b.tgz` → scp 覆盖
  `facet-0.5.6.tgz` → `pnpm install --dir C:/facet/facet-app`（better-sqlite3 gyp 失败 exit 1 仍属预期）→
  杀 `facet.js … work up` 旧进程 → `Start-ScheduledTask`。
- `win-admin`：旧 dist 备份 `C:\temp\facet-prev-173a3d5d46ae.js` → 系统 `tar.exe -xf` 解包 →
  覆盖 `node_modules\@finddatatechnology\facet\dist\*` 与 `package.json` → 停 `facetwork`、
  杀旧 node（23656）→ 启动（22936）。
- 校验：三台 `Get-FileHash dist/facet.js` 均 `a3f21c0127ad`，重启后心跳 10s/8s/15s，均 online。
- 真卡：`win-xinru3-dist-a3f21c-smoke-1`（钉 `win-xinru3`，不带 `gitDelivery:false`）→ `committed`、verdict pass。

## 还没做 / 边界

- `win-xinru3` / `win-xinru2-acp` 上没有"额度耗尽"的真实场景可复现（这两台账号有额度），
  `quota_rearm` / `quota_backoff` 的真卡证据只有 win-admin 这一条。
- `gitDelivery: false` 是卡级绕法；节点的默认口径已改为启动器里显式钉 `FACET_WORK_GIT_DELIVERY=0`
  （见 `docs/verification/onboard-acp-node.md` 的「启动器钉住交付开关」一节），xinru3 要真接带 git 交付的
  开发卡，仍得先给它配可用的 origin。
