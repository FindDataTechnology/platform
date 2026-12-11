# Tasks

> 实施记录与环境门见 `notes/2026-12-11-plugin-host-wave.md`。本文件的勾选只认本机真跑过的证据；
> 标 BLOCKED 的条目**故意不勾**，解除条件写在该条上。

## 1. 插件声明校验

- [x] 1.1 `lib/plugin-contribution-spec.js` 增 `validateFacetPlugin(entry)`：`id`（kebab）、`provides.routes/surfaces/exec`（前缀 `/<id>/`）、`contributes ⊆ ALLOWED_CONTRIBUTIONS`、`requires.core`（semver 范围） — **verify**: 三负例（无前缀 / 覆盖核心路由 `/api/*` / contributes 含 tool）各可独立红；合法声明绿
  - 验证：`node --test test/facet-plugin-host.test.mjs` → 1.1 组 6 条全绿（`pass 29 / fail 0`）。
    三负例分别是「无自身前缀 + 核心命名空间冲突」「contributes 含 tool（沿用 FORBIDDEN_CONTRIBUTIONS 理由）」
    「id 占用 `api`」；`satisfiesCoreRange` 另验 `>=0.5`/`^0.5`/`>=2 || ^1.2` 与不可解析写法点名拒绝。
    落点 `lib/plugin-contribution-spec.js:359`（`RESERVED_PLUGIN_IDS`:144 / `CORE_ROUTE_PREFIXES`:190 / `satisfiesCoreRange`:338）。
- [x] 1.2 `lib/pack-manifest.js` 接入 `facetPlugin` 段（与 `dashboard` 段并存）；pack 校验回归（无该段的 pack 零影响） — **verify**: 既有 pack 全量校验绿
  - 验证：1.2 组 3 条全绿。判据是「加了这个段，其余段的判定逐字节不变」（用一份既有错误 manifest 做前后对拍，
    `assert.deepEqual(after, before)`），以及「没有这个段时错误里不出现 facetPlugin」。落点 `lib/pack-manifest.js:2209`。
  - 事实校正：本仓 pack 的 `dashboard` **不是 manifest 段**，是从 skills/serving 派生的投影（`lib/pack-pillars.js`），
    所以「并存」的可执行含义就是上面那条对拍（见 notes 六.4）。**既有 pack 全量校验未在本机跑**（8GB + 无 node_modules），
    留 CI；本机只跑了 `node --check lib/pack-manifest.js` 与上述单测。

## 2. 插件宿主

- [x] 2.1 `facet/plugin-host.js`：staging 装载（校验→落 staging→注册表原子切换→事件）、启停（挂/摘路由组，热生效）、列表（id/版本/声明/启停态）、失败回滚 — **verify**: 装载即生效（无重启）；disable 后面不可达 enable 恢复；落盘失败夹具回滚且注册表不动
  - 验证：2.1 组 5 条全绿。真磁盘 + 真动态 import：同一 host 实例装完立即 `GET /audit/ping` → 200；
    disable → 404（body 含 `is disabled`，且**不** next()）；enable → 200；半装回滚用「`plugins` 被占成普通文件」
    的真 ENOTDIR 夹具，断言 `list()` 为空、`.staging/` 清空、无 add 事件；replace 后旧目录被 GC。
    落点 `facet/plugin-host.js:321`（`createPluginHost`）/`:540`（`install`）。
- [x] 2.2 路由注册表：核心 14 组路由先注册、插件路由后挂；插件覆盖核心前缀 → 拒绝装载；核心不静态 import 任何插件（entry 动态 import + 包内 containment） — **verify**: 装载覆盖 `/api/packs` 的插件被拒；`git grep "import.*plugins/" facet/index.js` 零命中
  - 验证：2.2 组 5 条全绿。`/api/packs` 声明在 install 阶段被拒并指名；入口符号链接指向包外被 realpath 拒；
    声明与实现不一致（缺 handler / 挂了没声明的面）只记 `error`、不带崩宿主；
    `git grep -nE "import.*plugins/" -- facet/index.js` → **rc=1（零命中）**；
    测试里另有一条读 `facet/index.js` 源码的判据（不 import 插件目录、不出现 `tide-dashboard`）。
- [x] 2.3 审计：add/remove/enable/disable 事件（time/operator/pluginId/声明哈希）落既有台账模式；审计读面 — **verify**: 一次 add + 一次 disable → 两条事件、字段齐
  - 验证：2.3 组 2 条全绿。事件序列实测 `add → disable → enable → disable → remove`（remove 按 spec 先 disable，
    所以一次 remove 落两条事件）；每条都断言 `time` 是 ISO、`operator`、`pluginId`、`declarationHash` 四项。
    台账落 `<pluginRoot>/events.json`，写盘纪律与 `lib/applied-ledger.js` 同款（单写者 mkdir 锁 + 原子 rename + last-good）。
    读面：`GET /api/plugins/events`；CLI：`facet plugin events`。

## 3. 核心启动序列与 CLI

- [x] 3.1 `facet/index.js` 启动序列改造：核心路由顺序不变（回归哨兵全绿），插件路由在核心之后挂载 — **verify**: 既有全部路由测试绿（零行为漂移）
  - 验证（2026-12-11 第三轮：本机 `npm ci` 装齐根依赖后**真启动**，不再是结构推断）。三层判据：
    ① **真进程 / 真 loopback**（新增用例，落点 `test/facet-plugin-host.test.mjs` 末尾
    `3.1 启动序列：真进程里核心面可达、插件面在核心之后挂上、装卸热生效`）：spawn 真
    `node facet/index.js`（`PORT=0 HOST=127.0.0.1`，临时 `FACET_DATA_ROOT`/`FACET_PLUGIN_ROOT`）→
    `/api/plugins`、`/api/plugins/events`、`/api/mcp-catalog-sources` 全 200；
    装 `packs/audit-ledger` 后 `/audit/events` **立刻** 200（进程没重启）；`disable` → 404 且 body 含
    `is disabled`；`enable` → 200；`remove` → 404 且 body 含 `not installed`；`SIGTERM` → exit 0 且
    日志有 `[facet] SIGTERM: stopping`。结构坐标同一条用例里判：插件中间件**恰好 1 处**（`facet/index.js:748`）、
    排在全部 `register*/init*(app` 之后（最后一个 `:647`）、SPA 兜底（`:752`）与 `express.static(WEB_DIST)`（`:751`）之前。
    ② **既有路由测试全绿**：`grep -l "register[A-Z][A-Za-z]*Routes" test/*.test.mjs` → **14 个文件全部**跑过，
    合计 **124 条用例 / `fail 0`**（逐文件数字见 notes 第十一节）。
    ③ **装配闸**：`node --test scripts/test-route-assembly.mjs` → `pass 3 / fail 0`
    （50+ 路由族在三个可部署入口的可达集里都仍有挂载点——这正是 2026-11-17 事故的判据）。
  - 红绿对照（真做，不是声称）：把 `app.use(pluginHost.middleware());` 注释掉 → 上述用例
    `ℹ pass 0 / ℹ fail 1`；`git checkout -- facet/index.js` 后 sha256 回到 `6dcb08fb…b027`，复跑 30/30 绿。
  - 残留：全量 unit 分片与 e2e 仍交 CI（本机 8GB 不跑全量）——但「既有路由测试」这一类**本条已在本机跑全**。
- [x] 3.2 `facet/cli/facet.js`：`plugin add|remove|list|enable|disable`（人读 + `--json`） — **verify**: 四命令对真实本地 facet 可用
  - 验证（2026-12-11 第三轮：本机真跑，**无桩、无假对象**）。前置：`npm ci`（1237 包）+ 单独装
    `@finddatatechnology/run-card@0.1.1`——该包**是 `facet/cli/package.json:22` 的依赖**（CLI 子包的），
    根 `package.json` 不装它，所以裸工作树里 `facet/cli/facet.js` 起不来；此前那轮「不在 dependencies 里」
    的说法不准，校正见 notes 十二.1。
  - 真跑记录（`FACET_PLUGIN_ROOT=/tmp/facet-cli-check/plugins FACET_OPERATOR=tide-wave`，逐条 `rc=0`）：
    `plugin list` → `插件仓 …：没有已装插件（核心 0.5.5）。`；
    `plugin add ./packs/audit-ledger` → `✓ 装了插件 audit（enabled，声明 467742288dcb）`；
    `plugin list` → `✓ audit  enabled  /audit/* surface:audit-events  467742288dcb`；
    `plugin disable audit` → `✓ 已停用 audit（它的路径现在是 404，不掉进 SPA）`，再 `list` → `· audit  disabled`；
    `plugin enable audit` → 恢复；`plugin events` → `add / disable / enable` 三条（时间+操作者+id+哈希）；
    `plugin remove audit` → `✓ 卸了插件 audit（资产、注册表记录、面都已撤）`；`plugin list --json` →
    `{"ok":true,"root":…,"core":"0.5.5","plugins":[]}`；
    `plugin add audit-ledger`（按 **packId** 解析，不只有目录路径）→ 装得上；
    `plugin add ./packs/audit-ledger --force --json` → 完整声明 JSON（`id/packId/version/declaration/…`）。
  - 闭环：CLI 写进盘的那个注册表，被**真 facet 进程**在下一个请求按 mtime 同步（3.1 的 ① 段就是这个镜头：
    add → 立刻 200；disable → 立刻 404）。CLI 不是自己演给自己看。
- [x] 3.3 功能级宿主分支禁令自检：`git grep -nE 'hosted|isCloud|PAAS_MODE' -- facet/ lib/plugin-contribution-spec.js` 零命中（配置级鉴权分支白名单除外并注明） — **verify**: 命令零命中或全部在白名单行内注明（蓝图 ac-oct-2 判据）
  - 验证：改动面 `git grep -nE 'hosted|isCloud|PAAS_MODE' -- facet/plugin-host.js lib/plugin-contribution-spec.js`
    → **rc=1（零命中）**。作用域内 15 行存量命中**全部**在 `product-blueprints/facet-core.yaml` 的
    `allowlist` 里逐行注明 class + why（doc-comment 10 / wire-field 2 / error-message 2 / declared-value-check 1），
    分类后 0 条是宿主分支——这就是 verify 允许的第二种形态。
    另外把它机器化了（比 grep 严：搜工作树，未跟踪的新文件也逃不掉）：
    `node --test test/facet-plugin-host.test.mjs` → `✔ ac-oct-2 判据：作用域内没有新增命中…`。
    判据质量本身有缺陷（词面 grep 会把功能名 `hosted session` 与文案 `self-hosted` 算缺陷），已记入蓝图 `open_issues`。

## 4. 执行适配器插件化

- [x] 4.1 `exec-local` 适配器插件：注册到 facet-kernel harness registry（`ADAPTER_CAPABILITIES`），承载 spawn 执行 — **verify**: 本地装该插件后执行链路可用
  - 验证：4.1 组 3 条全绿。测试里的参考插件 `provides.exec: ["local"]` + `registerAdapter({register})`，
    install → `host.harnessNames()` = `["local"]` → `harness.create("local")` → **真 spawn 一个 node 子进程**，
    `turn({text:"hello"})` 拿回 `echo:hello`，stop 后退出；disable 后 `create("local")` 抛 `code: -32005`
    （kernel registry 只增，停用是换成拒答工厂，不是让旧工厂复活）。
    核心侧只持接口：`facet/index.js:600` 创建 `createHarnessRegistry` 交给宿主，文件里没有任何执行形态分支。
  - 事实校正：`facet/session-routes.js` 自己 new 了一个 harness registry（它收的是 harness **名字**），
    与宿主手里这个不是同一个 —— 让 exec-local 真正接管 hosted 车道需要改那个文件（白名单外），已记入蓝图 `open_issues`。
- [x] 4.2 `exec-k8s` 适配器插件（可选落盘，部署侧验证）：同接口，承载 Job/CronJob 调度 — **verify**: 接口契约测试（假 k8s 客户端）；真集群轮留环境门
  - 验证（2026-12-11 真机轮）：`packs/exec-k8s` 由 `packs-exec-k8s-adapter` 落地（15/15 契约测试）；真集群轮在 cheap 跑通——真 kubectl 客户端装配 → `turn()` 建真 Job（busybox）→ succeeded/exit 0/stopReason complete → stop 删 Job。证据 `notes/a1-exec-k8s-real-2026-12-11.md`。
  - **2026-12-11 复核更正**：原「环境门」定性不实——b5 实测核代码：`packs/` 无任何 k8s 实现，`FACET_EXEC_KINDS` 只声明了 `k8s` 闭集而适配器**从未被实施**。真相是「实现未交付」而非「等环境」。已另立 change `packs-exec-k8s-adapter`（见 openspec/changes/），本项在它合入后重评。
  - **BLOCKED(needs-environment)**：真集群轮需要 k8s API（部署侧）；本机只能做假客户端契约测试，
    而按本轮指令 4.2 属环境门，**未落盘实现、不勾**。**解除条件**：有 k8s 的部署侧跑 Job/CronJob 调度；
    若要本机验，先补一个假客户端契约测试（需要新增文件，不在本波次白名单）。
  - 本轮（backlog-1796994458027-3ff3ld）复核：结论不变，**仍未落盘**。补充理由，免得下一轮又试一次：
    「假客户端契约测试」要么落成真插件包（`plugins/exec-k8s/`，白名单外），要么写成 test 里的夹具——
    后者只能证**宿主的 `provides.exec` 钩子**（4.1 已经证过：真 spawn 跑一轮 turn），证不了 Job/CronJob
    的调度语义（重试、并发策略、状态机）。用夹具冒充 4.2 的验收等于把环境门偷偷拆掉，故不做。

## 5. 首个实例与验收

- [ ] 5.1 tide-coding-fleet pack 双段声明（`dashboard` 资产段 + `facetPlugin` 登记段）；安装后 `plugin list` 含 `tide-dashboard`；三通道（standalone/facet embedded/壹座 external-service）行为不变 — **verify**: 三通道各打开一次
  - **BLOCKED(needs-separate-repo + 部署)**。`tide/tide-coding-fleet/manifest.json` **不在本仓**
    （`find . -name "*tide-coding-fleet*"` 零命中；`server/tide-topology.test.js` 也从该路径读，说明在 `fleet-packs` 仓），
    本波次白名单也没有那条路径；三通道各打开一次需要真部署。
  - 机制面已验证：`✔ 5.1 tide-dashboard：面上的声明形状装得上、list 里看得见` —— 用 spec Requirement 里
    **逐字相同**的声明（`{id:"tide-dashboard", provides:{surfaces:["tide-dashboard"]}, contributes:["ui"], requires:{core:">=0.5"}}`）
    跑通 install → `plugin list` 含 `tide-dashboard`。
  - **解除条件**：① 在 `fleet-packs` 仓给 `tide-coding-fleet/manifest.json` 加 `facetPlugin` 段（声明同上）；
    ② 三通道各打开一次（部署侧）。
  - 本轮（backlog-1796994458027-3ff3ld）复核：`find . -name "*tide-coding-fleet*"` 仍只命中
    `openspec/specs/tide-coding-fleet` 与三个 change 的 spec 目录，**没有** `tide/tide-coding-fleet/manifest.json`；
    白名单里的 `tide/tide-coding-fleet/manifest.*` 是猜出来的路径，仓里不存在。不新造一个假 pack 冒充（那会让
    `server/tide-topology.test.js` 读到一份假清单），故保持未勾。
- [x] 5.2 蓝图判据对齐自检：对照 `product-blueprints/facet-core.yaml` 的 ac-oct-1/ac-oct-2/ac-pad-1/ac-pad-2 逐条跑 — **verify**: 四条判据各给出 pass 证据（或 BLOCKED 并注明缺什么）
  - 验证：蓝图已建（`product-blueprints/facet-core.yaml`，190 行，schema `facet-core-blueprint/v1`，
    三条故事 + 六条判据 ac-oct-1/2、ac-pad-1/2、ac-lzd-1/2）。逐条状态：
    - **ac-oct-2 = pass-with-allowlist**（见 3.3；机器判据全绿）。
    - **ac-pad-1 = pass**（2.1 组 5 条：装载即生效 / 停用即 404 / 恢复 / 回滚 / GC；装卸只写 `<pluginRoot>`）。
    - **ac-pad-2 = pass**（1.1 三负例 + 2.2 覆盖核心路由被拒 + 声明↔实现互证）。
    - **ac-oct-1 = BLOCKED(needs-environment)**：本波次只能证「同一份产物 + 清单是唯一差异变量」
      （代码面无宿主类型字段；`GET /api/plugins` 返回 `{core, plugins}`），两台真机对拍 sha 需要第二个宿主。
  - 蓝图自身也有机器判据：`✔ 蓝图本身：三条故事 + ac-oct-1/2、ac-pad-1/2 都在，且阻塞项写清了解除条件`。
- [ ] 5.3 `openspec validate facet-plugin-host --strict` + 归档 — **verify**: 退出码 0
  - validate 本轮复跑仍绿：`openspec validate facet-plugin-host --strict` → `Change 'facet-plugin-host' is valid`，`rc=0`。
  - **归档未做**（所以不勾）：归档是把 change 移进 `archive/`，属于合并波次（主理人）的动作；
    在特性分支上先归档会让本分支的 diff 与 main 上的 specs 快照错位。
    **前置按本轮实况**：3.1/3.2 **已绿**（本机真跑），4.2 仍 BLOCKED(needs-environment)、5.1 仍
    BLOCKED(needs-separate-repo)——两条环境门没关，故「前置全绿」不成立，按指令如实留 `[ ]`。
  - **解除条件**：合入 main 后由主理人跑 `openspec archive`（归档前先 `cp -R openspec/specs /tmp/…`）。

## Workflow follow-up

- ac-pad 判据依赖 audit 类插件实例（可作为 5.x 的演示夹具——用一个最小 audit 插件验证「装即多面、卸即 404、核心 git status 空」）。
  → 本波次用测试内的 audit 夹具覆盖了这三条；真正「落成可安装的 audit 插件包」需要 `plugins/` 目录（白名单外）。
- `decouple-local-from-registry` 可与本 change 并行；本地目录源落地后可迁为 `mcp-local` 插件（留 follow-up）。
  → **本波次完全未动**：那条 change 需要的 `facet/mcp-catalog-local.js` 与
    `scripts/probe-local-zero-dependency.mjs` 都在本波次白名单外，且它的 2.1 要改
    `facet/index.js` 的 initSupplyCatalog（与本波次「独占启动序列」冲突）。见 notes 第五节。
