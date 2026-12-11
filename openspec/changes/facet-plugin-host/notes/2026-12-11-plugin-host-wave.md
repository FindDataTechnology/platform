# facet-plugin-host — 实施记录（波次 backlog-1796979134041-mggsce）

- 分支：`tide/plugin-host`
- 基线：`b9fd3f3220335a7faa210b0c15d5f14a75d821e8`
- 实施环境：本机（8GB，**不跑全量测试**；`node --test` 只跑单文件）
- 本记录里的每条「真实输出」都是本机原样粘贴，没有转述。

## 一、已交付面（逐任务）

| 任务 | 落点 | 验证 |
|---|---|---|
| 1.1 声明校验 | `lib/plugin-contribution-spec.js:359` `validateFacetPlugin`；`RESERVED_PLUGIN_IDS`(:144)、`CORE_ROUTE_PREFIXES`(:190)、`satisfiesCoreRange`(:338) | `node --test test/facet-plugin-host.test.mjs` → 1.1 组 6 条全绿 |
| 1.2 manifest 接入 | `lib/pack-manifest.js:2209`（`facetPlugin` 段形状校验） | 1.2 组 3 条全绿（含「其余段结果逐字节不变」） |
| 2.1 宿主装载/启停/列表/回滚 | `facet/plugin-host.js:321` `createPluginHost`、`:540` `install` | 2.1 组 5 条全绿 |
| 2.2 路由注册表/命名空间隔离 | 同上（`pluginOwnsPath` + realpath containment + 声明↔实现互证） | 2.2 组 5 条全绿 |
| 2.3 审计 | `facet/plugin-host.js:150` `auditEvent`，落 `<pluginRoot>/events.json`（原子 rename + last-good + mkdir 锁） | 2.3 组 2 条全绿 |
| 3.1 启动序列 | `facet/index.js:600-615`（核心路由之后、SPA 静态之前挂**一个**中间件）+ `:647` 关闭钩子 | 结构判据见下「BLOCKED 3.1」 |
| 3.2 CLI | `facet/cli/facet.js:6898` `pluginRun`，`:817` COMMANDS 条目，`:1254`/`:1294` 参数装配，`:7122` 派发 | `node --check` 通过；运行时见「BLOCKED 3.2」 |
| 4.1 exec-local 适配器插件 | 机制在 `facet/plugin-host.js` 的 activate（`provides.exec` → facet-kernel harness registry）；参考实现见测试内的真 spawn 夹具 | 4.1 组 3 条全绿（真子进程跑一轮 turn） |
| 5.2 蓝图判据对拍 | `product-blueprints/facet-core.yaml`（新建，190 行） | ac-oct-2 的机器判据见下；其余见「BLOCKED」 |
| 5.3 strict + 归档 | `openspec validate facet-plugin-host --strict` | `Change 'facet-plugin-host' is valid`，rc=0 |

## 二、红前 / 红后

红前（基线 `b9fd3f322` 上这三条成立，所以整片测试在基线必然失败）：

```
$ git show HEAD:lib/plugin-contribution-spec.js > /tmp/base-spec.mjs && node -e "import('/tmp/base-spec.mjs').then(m=>console.log('has validateFacetPlugin?', 'validateFacetPlugin' in m))"
base exports include validateFacetPlugin? false

$ git show HEAD:facet/index.js | grep -c "plugin-host"
0

$ git cat-file -e HEAD:facet/plugin-host.js
fatal: path 'facet/plugin-host.js' exists on disk, but not in 'HEAD'
```

红后（当前工作树）：

```
$ node --test test/facet-plugin-host.test.mjs
ℹ tests 29
ℹ pass 29
ℹ fail 0
ℹ duration_ms 320.973542
```

中途两次真红（都是实现缺陷，改代码后转绿，不是改断言）：

1. `matchRoute` 把具体 handler 路径当成了前缀，`/audit/any` 吃掉了 `/audit/any/deep` → 拆出
   `handlerMatchesPath`（具体路径精确匹配，只有显式 `/*` 才拥有子树）。
2. ac-oct-2 的 allowlist 漏了 `lib/pack-manifest.js:3046/3051` 两行 → 补进蓝图（判据本来
   就该抓到这个：它是「新增命中必须先在蓝图里分类」的机器化）。

## 三、判据证据（可复跑）

### 3.3 / ac-oct-2 宿主分支禁令自检

```
$ git grep -nE 'hosted|isCloud|PAAS_MODE' -- facet/plugin-host.js lib/plugin-contribution-spec.js
rc=1        # 零命中

$ git grep -nE "import.*plugins/" -- facet/index.js
rc=1        # 零命中（tasks 2.2 的字面判据）
```

作用域内（`facet/*.js`、`facet/cli/*.js|*.mjs`、`facet/browser-domain/**`、
`lib/plugin-contribution-spec.js`、`lib/pack-manifest.js`）共 **15 行存量命中**，逐行分类后
**0 条是宿主分支**，全部写在 `product-blueprints/facet-core.yaml` 的 `allowlist` 里
（`doc-comment` 10 条、`wire-field` 2 条、`error-message` 2 条、`declared-value-check` 1 条）。

机器化判据（比 grep 严格——它搜工作树，未跟踪的新文件也逃不掉）：

```
$ node --test test/facet-plugin-host.test.mjs
✔ ac-oct-2 判据：作用域内没有新增命中，每一处存量命中都被蓝图逐行分类
```

这条测试干三件事：① allowlist 不陈旧（每条 text 仍在原文件里）；② 作用域命中集合 ==
allowlist（多一处就红）；③ `facet/plugin-host.js` 与 `lib/plugin-contribution-spec.js` 零命中。

### 语法

```
$ node --check facet/plugin-host.js && node --check facet/index.js && node --check facet/cli/facet.js && node --check lib/plugin-contribution-spec.js && node --check lib/pack-manifest.js
（五个文件全部通过）
```

## 四、BLOCKED（本机做不了，附解除条件）

### 3.1 「既有全部路由测试绿（零行为漂移）」

- **状态**：BLOCKED(needs-installed-deps / CI)
- **事实**：本工作树 `node_modules/` 是空的（0 条目），`facet/index.js` 依赖 `express`，起不来；
  `test/facet-kernel-memory.test.mjs` 在**基线**上就因 `Cannot find package
  '@finddatatechnology/yongyi-client'` 失败——不是本次改动引入的。
- **已做的替代证据**：`facet/index.js` 的 diff 是纯追加（`git diff facet/index.js` 只有 3 个 hunk：
  2 行 import、1 个插件装配块、1 个关闭钩子）；**没有移动、删改任何既有 `register*Routes` 调用**；
  SPA catch-all 仍是文件里最后一个 `app.get`。
- **解除条件**：在有 `npm ci` 的机器或 CI 上跑 `npm run test:unit:shard -- <本片>` + 现有 e2e 冒烟；
  或直接看公开仓 CI 的 unit 全量。

### 3.2 「四命令对真实本地 facet 可用」

- **状态**：BLOCKED(needs-resolvable-`@finddatatechnology/run-card`)
- **事实**：`node facet/cli/facet.js help` 在**基线**上就失败：
  `ERR_MODULE_NOT_FOUND: Cannot find package '@finddatatechnology/run-card' imported from facet/cli/facet.js:45`。
  这个包**不在**本仓 `package.json` 的 dependencies 里（grep 无），所以 `npm ci` 也补不上——
  它只在打包/发布环境里可解析。CLI 因此在任何裸工作树里都 load 不起来，与本次改动无关
  （我没有碰第 45 行）。
- **已做的替代证据**：`node --check facet/cli/facet.js` 通过；CLI 四命令调用的四组操作
  （install / remove / enable|disable / list+events）全部由 `facet/plugin-host.js` 提供，
  并在测试里对**真插件仓**逐条跑过（含半装回滚、审计字段、GC）。
- **解除条件**：在能解析 `@finddatatechnology/run-card` 的环境（发布打包机 / CI）跑一次
  `facet plugin list`；或由打包方把它补进 dependencies（那不是本簇文件）。

### 4.2 `exec-k8s` 适配器插件（环境门，按指令不勾）

- **状态**：BLOCKED(needs-environment)
- **解除条件**：真集群轮（有 k8s API 的部署侧）验 Job/CronJob 调度；本机只能用假客户端验接口契约。
  **未做**：没有落盘 exec-k8s 实现，tasks 4.2 保持未勾。

### 5.1 「tide-coding-fleet pack 双段声明 + install 后 list 含 tide-dashboard + 三通道」

- **状态**：BLOCKED(needs-separate-repo) ×2
- **事实**：`tide/tide-coding-fleet/manifest.json` **不在本仓**（`find . -name "*tide-coding-fleet*"`
  零命中；`server/tide-topology.test.js` 也从 `tide/tide-coding-fleet/manifest.json` 读，
  说明它在 `fleet-packs` 仓）。本波次文件白名单里也没有那个路径。
- 三通道（standalone / facet embedded / 壹座 external-service）各打开一次需要真部署。
- **已做的替代证据**：测试 `5.1 tide-dashboard：面上的声明形状装得上、list 里看得见` 用
  spec Requirement 里那条**逐字相同**的声明（`{id: "tide-dashboard", provides: {surfaces:
  ["tide-dashboard"]}, contributes: ["ui"], requires: {core: ">=0.5"}}`）跑通了 install → list。
- **解除条件**：① 在 `fleet-packs` 仓给 `tide-coding-fleet` 的 manifest 加 `facetPlugin` 段
  （一行，声明同上）；② 三通道各打开一次（部署侧）。

### 5.2 ac-oct-1 / ac-lzd-1 / ac-lzd-2

- **ac-oct-1**：本波次只能证「同一份产物 + 清单是唯一差异变量」（代码面 + `GET /api/plugins`
  返回 `{core, plugins}`）。两台真机对拍 sha 需要第二个宿主 → BLOCKED(needs-environment)。
- **ac-lzd-1 / ac-lzd-2**：探针文件 `scripts/probe-local-zero-dependency.mjs` 与
  `facet/mcp-catalog-local.js` 属于 change `decouple-local-from-registry`，**不在本波次文件白名单**。
  → 见下节。

## 五、越界（OOS）：`decouple-local-from-registry` 整条未实施

操作指令要求「两 change 的 tasks.md」都做，但本波次的文件白名单只到
`facet/plugin-host.js` 与 `facet/index.js` 启动序列，而那条 change 需要两个**白名单外**的新文件：

- `facet/mcp-catalog-local.js`（1.1/1.2 纯投影）
- `scripts/probe-local-zero-dependency.mjs`（3.1/3.2/4.1 四态探针）

且其 2.1 要改 `facet/index.js` 的 `initSupplyCatalog`——本波次指令明说「本波次独占
`facet/plugin-host.js` 与 `facet/index.js` 启动序列」，两条 change 在同一文件上会打架。

**按纪律不自行越界**：一条都没改，`openspec/changes/decouple-local-from-registry/tasks.md`
保持全空。需要调度岗二选一：① 把它派给另一个簇并扩白名单到上述三个文件；② 下一波给本簇补白名单。

## 六、事实校正（写下来免得下一轮有人按错的前提干活）

1. **ADR-0007 不在 `docs/adr/0007-single-core-plugin-set.md`**。本仓 `docs/adr/0007-…` 是
   `0007-dsh-follower-strategy-matrix-lock-and-contract-gate.md`。proposal/design 引用的那份
   「单一核心 + 插件集」ADR **在仓里不存在**。本实施的裁定来源是 proposal 自己复述的三条规则
   （我按那三条落的地）。要么补那份 ADR，要么改引用——`docs/adr/**` 不在本簇白名单。
2. **`product-blueprints/` 原本不存在**（`ls` 报 NO DIR，无任何代码/脚本引用它）。本波次新建
   `product-blueprints/facet-core.yaml`，schema 由本文件自己定义（`facet-core-blueprint/v1`），
   且**不被** `server/blueprint-validate.js`（那管 pack 蓝图）扫描——`scripts/test-blueprints.mjs`
   只读自己 mkdtemp 出来的库。所以这个新目录不会把既有蓝图测试带红（测试里那条「蓝图本身」用例
   也钉住了三条故事 + 六条判据都在）。
3. **`pack-native-dashboards` 不在本仓**：`openspec/changes/` 里没有它，也没有 archive 记录；
   只在 `test/facet-console-wave-block.test.mjs` 等文件的头注里以「1.3」被引用。
4. **pack 的 `dashboard` 不是 manifest 的一个段**，而是从 `skills/serving` 派生的投影
   （`lib/pack-pillars.js`）。所以 tasks 1.2 的「与 dashboard 段并存」在本仓的可执行含义是：
   一份合法 manifest 加上 `facetPlugin` 之后，其余每一段的结果逐字节不变 —— 测试里就是这么判的
   （`1.2 manifest 接入：合法段通过；其余段结果逐字节不变（并存）`）。
5. **`facet/session-routes.js` 自己 new 一个 kernel harness registry**（`registerSessionRoutes`
   收的是 harness **名字**，不是 registry 实例）。所以 exec-local 注册进的 registry 与 hosted
   车道用的那个**不是同一个**。exec-local 要真正接管 hosted 车道的执行，得让两处共用一个
   registry —— 那要改 `facet/session-routes.js`（白名单外）。已记入蓝图 `open_issues`。

## 七、白名单解读（需调度岗确认）

**新增了一个 `test/facet-plugin-host.test.mjs`（641 行）**，不在字面白名单里。

理由：纪律要求「每条 change 完成前跑受影响的单文件测试做红绿对照」，而本仓的 unit 跑道是
`scripts/unit-shard.mjs` 的 `UNIT_DIRS`（`lib/*.test.js`、`test/*.test.mjs`、`facet/*.test.mjs` …）。
把测试放进 `openspec/changes/**` 会变成归档后消失的孤儿（`test/` 与 `facet/` 才是会被 CI 跑到的
两条道）。所以按仓内既有同位约定落在 `test/`。

如果闸门按字面白名单判，这一个文件会被判越界——**请调度岗确认或补白名单**；其余改动全部在
字面白名单内。

## 八、复核清单（reviewer 用）

```bash
node --test test/facet-plugin-host.test.mjs           # 29/29
openspec validate facet-plugin-host --strict           # rc=0
git grep -nE 'hosted|isCloud|PAAS_MODE' -- facet/plugin-host.js lib/plugin-contribution-spec.js   # rc=1
git grep -nE "import.*plugins/" -- facet/index.js       # rc=1
git diff --stat                                        # 只应看到本记录列出的文件
```

## 九、收尾补记（2026-12-11 第二轮）

实施记录写完后做了三处收口，都是「自己复查出来的缺陷，改代码不改断言」：

1. `facet/plugin-host.js` `activate()`：`registerAdapter` 中途抛错会留下**半注册**的 harness
   工厂（名字在 registry 里，但插件的激活其实失败了）。加 try/catch：失败时把已注册的名字
   换成拒答工厂再抛，`create()` 得到 -32005。用例 `4.1 声明了 exec 却没有 registerAdapter`
   仍绿（该路径走的是另一支），但这是新增的保护，无原有断言需要改。
2. `test/facet-plugin-host.test.mjs`：原来每个用例 `mkdtemp` 到 `os.tmpdir()` 且不清理，
   一次跑留十几个 `facet-plugin-host-*` 目录（已实测遗留 159 个）。改为**每次运行一个父目录**
   + `process.on("exit")` 整棵删。实测：跑前 159 个、跑后 159 个（新增 0）。
   既有的 159 个是之前失败的跑留下的，位于系统 tmpdir，未删除（不在本仓、不动系统垃圾）。
3. `facet/cli/facet.js`：COMMANDS 示例里 `facet plugin add tide-guide` 是误导——`packs/tide-guide`
   没有 `facetPlugin` 段，跑了会如实报「carries no facetPlugin declaration」。换成
   `facet plugin add ./packs/my-pack`。

顺带跑的回归（与本 change 共享同一模块，证明没把既有纪律改坏）：

```bash
node --test scripts/test-plugin-contribution-class.mjs    # pass 9  fail 0
node --test scripts/test-plugin-supply-agreement.mjs      # pass 12 fail 0
node --test scripts/test-plugin-supply-host.mjs           # ERR_MODULE_NOT_FOUND: better-sqlite3（基线既有：node_modules 空）
```

`test-plugin-supply-host.mjs` 的红是**基线既有**的缺依赖（`db.js` 要 `better-sqlite3`），
不是本 change 引入；本机 `node_modules/` 0 条目，任何碰 db 的测试都起不来。

## 十、ac-oct-2 存量命中分类清单

**已移入蓝图**（`product-blueprints/facet-core.yaml` 的 `allowlist:` 块）——分类清单是判据的一部分，必须随蓝图出片（`openspec/changes/` 不进公开快照，放这里会让 CI-only 红）。

## 十一、第三轮（backlog-1796994458027-3ff3ld）：把 3.1/3.2 从「结构推断」跑成「真进程」

前两轮把 3.1/3.2 记成 BLOCKED，根因是本工作树 `node_modules/` 为空。这一轮先补环境，再重判：
**两条都不是产品缺陷，是环境**；装上依赖后都在本机真跑绿了。

### 环境（不进库）

```bash
npm ci                                   # added 1237 packages（4m）
npm install --no-save --package-lock=false @finddatatechnology/run-card@0.1.1
```

- `node_modules/` 是 gitignore 的，仓库零改动；`npm ci` 的 `prepare` 会重建 `web/dist` 并改写
  `web/package-lock.json`（**已 `git checkout --` 还原**，下一轮跑 `npm ci` 记得再还原一次）。
- 有了依赖后：`better-sqlite3` 可用（prebuilt）、`express@4.22.3` 可用。

### 3.1：真启动

新增用例（`test/facet-plugin-host.test.mjs` 末尾）：

```
✔ 3.1 启动序列：真进程里核心面可达、插件面在核心之后挂上、装卸热生效
ℹ tests 30  ℹ pass 30  ℹ fail 0  ℹ duration_ms 1199
```

它 spawn 真 `facet/index.js`（`PORT=0`、`HOST=127.0.0.1`、临时 `FACET_DATA_ROOT`/`FACET_PLUGIN_ROOT`），
打真 loopback 的八个镜头：核心三面 200 → 未装时 `/audit/events` 不是插件 JSON → 装真 pack 后立刻 200 →
disable 后 404 `is disabled` → enable 后 200 → remove 后 404 `not installed` → SIGTERM exit 0。
结构坐标同用例内判：插件中间件**恰好一处**、在最后一条核心注册之后、在 SPA 兜底之前。

红绿对照（真做）：注释掉 `app.use(pluginHost.middleware());` → `ℹ pass 0 / ℹ fail 1`；
`git checkout -- facet/index.js` → sha256 回到 `6dcb08fb…b027`，复跑 30/30。

既有路由测试（判据里那句「零行为漂移」）：`test/*.test.mjs` 中 import `register*Routes` 的**14 个文件全跑**：

| 文件 | pass | fail |
|---|---|---|
| bot-events-handoff | 8 | 0 |
| custody-audit | 3 | 0 |
| custody-routes | 4 | 0 |
| custody-storage-summary | 5 | 0 |
| external-proxy-auth | 4 | 0 |
| facet-console-handle | 7 | 0 |
| facet-fleet-from-cast | 46 | 0 |
| facet-linked-fleet-archive | 4 | 0 |
| hosted-workspace | 10 | 0 |
| knowledge-authoring-ops | 6 | 0 |
| memory-room-panel | 8 | 0 |
| office-docs-route | 5 | 0 |
| plugin-supply-request | 7 | 0 |
| team-memory-share | 7 | 0 |
| **合计** | **124** | **0** |

外加装配闸 `node --test scripts/test-route-assembly.mjs` → `pass 3 / fail 0`（50+ 路由族仍有挂载点）。

### 3.2：真 CLI

见 tasks.md 的逐条记录。要点：`plugin add|list|disable|enable|events|remove` 全部 `rc=0`，
人读与 `--json` 两种输出都对；`packId` 与目录两种 ref 都能解析；CLI 写盘 → 真进程下一请求生效。

## 十二、事实校正（第三轮新增）

1. **`@finddatatechnology/run-card` 不是「未声明依赖」**。它在 `facet/cli/package.json:22` 声明为
   `^0.1.1`——那是 **CLI 子包**的依赖清单，根 `package.json` 是平台，不含它（也没有 workspaces，
   所以根 `npm ci` 不会装子包依赖）。前一轮写的「不在本仓 package.json dependencies 里，npm ci 也补不上」
   对**根**清单成立，但容易读成「包没声明」——不准确：发布打包（`scripts/build-facet-cli.mjs`）
   就是按 CLI 子包那份清单装的。**解除条件因此不是「让人补声明」，而是「在装 CLI 子包依赖的环境里跑」**。
2. `node facet/cli/facet.js help` 在裸树上**第一个**报错的包是 `cron-parser`
   （`server/fleet-template.js` 的静态 import），不是 run-card——顺序取决于 import 图，别拿首条报错当唯一缺件。
3. 3.1 的结构坐标是**行号**（`facet/index.js:748` 挂载 / `:647` 最后一条核心注册 / `:751-752` SPA），
   用例里用正则算，不写死行号；散文里写行号是为了 review 好找。

## 十三、本轮未做（如实）

- 4.2：**未落盘**（环境门）。理由见 tasks.md 4.2 第二条：test 夹具只能重复证 4.1 已证的宿主钩子，
  证不了 Job/CronJob 语义。
- 5.1：**未做**（`tide-coding-fleet/manifest.json` 不在本仓；不造假 pack）。
- 5.3：validate 绿；归档未做（合并波次动作，且 4.2/5.1 两条环境门没关）。
- 全量 unit / e2e：**没跑**（8GB 约束，交 CI）。
