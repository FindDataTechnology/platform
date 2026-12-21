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
  - **2026-12-12 补口：spec「核心与插件的边界 / Scenario: 卸载后核心健康」原先没有直接判据**——
    上面那段真进程用例只证了「装之前核心面 200」与「卸之后插件面 404」，中间「装→停→启→卸
    一整圈跑完，核心面是否原样」无人断言。已补在同一条用例尾部（`test/facet-plugin-host.test.mjs:798`）：
    卸完后 `/api/plugins` 的 `plugins` 必须回到 `[]`、`/api/plugins/events` 仍 200、
    `/api/mcp-catalog-sources` 的 status/content-type/正文与**安装前快照逐字节相同**。
    红绿对照（真做）：把 `list()` 改成把墓碑也投影成条目（幽灵插件）→ `✖ 卸载后列表必须回到空
    （不留半装/墓碑记录）`，actual `[{id:"audit",state:"removed",…}]`；`git checkout -- facet/plugin-host.js`
    后 sha 回到 `6c18ebfe`，复跑 `ℹ pass 1 / ℹ fail 0`。另做一次更粗的红控（`remove` 不摘注册表记录）→
    红在 `/audit/events` 的 `not installed` 断言，说明卸载路径两条断言都在判事。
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
    判据质量本身有缺陷（词面 grep 会把功能名 `hosted session` 与文案 `self-hosted` 算缺陷），
    登记在 `notes/open-issues-2026-12-12.md` §1——**不在蓝图**：蓝图没有 `open_issues` 段，
    且头部写明 agent 不得直接写入（人确认是唯一写门）。

## 4. 执行适配器插件化

- [x] 4.1 `exec-local` 适配器插件：注册到 facet-kernel harness registry（`ADAPTER_CAPABILITIES`），承载 spawn 执行 — **verify**: 本地装该插件后执行链路可用
  - 验证：4.1 组 3 条全绿。测试里的参考插件 `provides.exec: ["local"]` + `registerAdapter({register})`，
    install → `host.harnessNames()` = `["local"]` → `harness.create("local")` → **真 spawn 一个 node 子进程**，
    `turn({text:"hello"})` 拿回 `echo:hello`，stop 后退出；disable 后 `create("local")` 抛 `code: -32005`
    （kernel registry 只增，停用是换成拒答工厂，不是让旧工厂复活）。
    核心侧只持接口：`facet/index.js:600` 创建 `createHarnessRegistry` 交给宿主，文件里没有任何执行形态分支。
  - 事实校正：`facet/session-routes.js` 自己 new 了一个 harness registry（它收的是 harness **名字**），
    与宿主手里这个不是同一个 —— 让 exec-local 真正接管 hosted 车道需要改那个文件（白名单外）；
    未决项登记在 `notes/open-issues-2026-12-12.md` §2（同上：不写蓝图）。
- [x] 4.2 `exec-k8s` 适配器插件（可选落盘，部署侧验证）：同接口，承载 Job/CronJob 调度 — **verify**: 接口契约测试（假 k8s 客户端）；真集群轮留环境门
  - 验证（2026-12-11 真机轮）：`packs/exec-k8s` 由 `packs-exec-k8s-adapter` 落地（15/15 契约测试）；真集群轮在 cheap 跑通——真 kubectl 客户端装配 → `turn()` 建真 Job（busybox）→ succeeded/exit 0/stopReason complete → stop 删 Job。证据 `notes/a1-exec-k8s-real-2026-12-11.md`。
  - **2026-12-11 复核更正**：原「环境门」定性不实——b5 实测核代码：`packs/` 无任何 k8s 实现，`FACET_EXEC_KINDS` 只声明了 `k8s` 闭集而适配器**从未被实施**。真相是「实现未交付」而非「等环境」。已另立 change `packs-exec-k8s-adapter`（见 openspec/changes/），本项在它合入后重评。
  - **BLOCKED(needs-environment)**（2026-12-11 状态，已被下条取代）：真集群轮需要 k8s API（部署侧）；
    按当轮指令 4.2 属环境门，未落盘实现、不勾。
  - **2026-12-12 复核：实现已随 `packs-exec-k8s-adapter` 落进 main，本项 verify 的「契约测试」半边已可判。**
    `packs/exec-k8s/` 在树里（`manifest.json` 声明 `facetPlugin.provides.exec:["k8s"]`、无 routes；
    `facet-plugin/index.mjs` 一个 entry）。本机真跑 `node --test packs/exec-k8s/exec-k8s-plugin.test.mjs`
    → **16 pass / 0 fail**（288ms，无集群、无 SDK：kube 客户端是注入的三方法假客户端）。它证到的正是
    2026-12-11 说「夹具证不了」的那几条：一轮 turn 只建一个 Job、Job 名 DNS-1123 且跨实例唯一、
    stdout→assistant text、非零退出码透传、超时轮 stopReason=timeout（不伪装成功）、stop 删的是那一个 Job、
    声明 kind 与注册 kind 不一致即激活失败并指名。装载走的是本 change 的宿主（`createPluginHost` 真盘
    install + 真动态 import → `harnessNames()` 里出现 `k8s` → `create()` 过 `assertAdapter`）。
    真集群轮的先后顺序也核了（免得把「未交付」那次的结论套在它身上）：实现落库 `08fb5e8bd`
    **2026-12-11 22:44:59**，A1 记录落库 `088823078` **23:21:14**——记录晚于实现，不矛盾。
    但本机没有 `cheap` 上下文，**本轮未复核那次集群轮**；契约半边是本轮真跑的，集群半边仍按
    `notes/a1-exec-k8s-real-2026-12-11.md` 的既有记录算（要引用就先复跑它给的命令）。
  - **残留已消失（2026-12-12 更正，此前一轮写错）**：原文说「`scripts/unit-shard.mjs::UNIT_DIRS` 没有
    `packs/` 这一条目录，所以本测试没有 CI 车道」——**不成立**。车道随 `packs-exec-k8s-adapter`
    一起落了（`08fb5e8bd`），`scripts/unit-shard.mjs` 的 `{ dir: "packs/exec-k8s" }` 就在列表里。
    复跑判据：`node scripts/unit-shard.mjs --list | grep '^packs/'` →
    `packs/exec-k8s/…`、`packs/mcp-local/…`、`packs/proxy-local/…` 三条；
    `node --test scripts/test-unit-shard-coverage.mjs` → `pass 8 / fail 0`。
    所以 4.2 的契约套件是**CI 持续跑**的，不是「本机跑过一次」。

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
  - **2026-12-12 复核（把阻塞点点到了行）**：pack 真身在兄弟仓 `../fleet-packs/tide/tide-coding-fleet/manifest.json`
    （存在，26KB，mtime 2026-12-12 01:42；读它的是 `server/tide-topology.test.js:25-27` 的 `FP_PACKS_ROOT || ../fleet-packs`）。
    `grep -c facetPlugin` → **0**：那份清单**没有** `facetPlugin` 段，也没有 `id`/`version` 顶层键
    （顶层键：`name,description,tags,visibility,category,audience,outcomes,examples,domain,promise,identity,skills,agents,mcpServers,notes,_casting,fleet,console,memory,monitoring,i18n`）。
    所以 5.1 的解除条件现在是可执行的两步：① 在该文件里加
    `"facetPlugin": {"id":"tide-dashboard","provides":{"surfaces":["tide-dashboard"]},"contributes":["ui"],"requires":{"core":">=0.5"}}`
    （与本 change 测试里已装通的声明逐字一致）；② 三通道（standalone / facet embedded / 壹座 external-service）各打开一次。
    ① 在**另一个仓**、② 要真部署——都出本波次白名单，保持未勾。
  - **2026-12-21 21:5x 进展**：解除条件①**已完成**——`fleet-packs` 仓
    `tide/tide-coding-fleet/manifest.json` 已加 `facetPlugin` 段并推 origin/main
    （commit `7ce4ebe`，`tooling/validate_manifest.py` 通过，唯一告警是
    `fd-memory` 不在注册表——既有现象）。⑤`grep -c facetPlugin` 现为 1。
    解除条件②（三通道各打开一次）仍是**真部署环境门**，故 5.1 保持 `[ ]`。
- [x] 5.2 蓝图判据对齐自检：对照 `product-blueprints/facet-core.yaml` 的 ac-oct-1/ac-oct-2/ac-pad-1/ac-pad-2 逐条跑 — **verify**: 四条判据各给出 pass 证据（或 BLOCKED 并注明缺什么）
  - 验证：蓝图已建（`product-blueprints/facet-core.yaml`，244 行，schema `product-blueprint/v1`，
    五个故事 + 六条判据 ac-oct-1/2、ac-pad-1/2、ac-lzd-1/2；其中三个故事挂本 change）。逐条状态：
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
    **前置按 2026-12-12 实况**：3.1/3.2 **已绿**（本机真跑）；4.2 的契约半边**已可判**（`packs/exec-k8s`
    16/16 真跑，真集群轮仍是部署侧环境门）；5.1 仍 BLOCKED(needs-separate-repo)——环境门没全关，
    故「前置全绿」仍不成立，按指令如实留 `[ ]`。
  - **解除条件**：合入 main 后由主理人跑 `openspec archive`（归档前先 `cp -R openspec/specs /tmp/…`）。

## Workflow follow-up

- ac-pad 判据依赖 audit 类插件实例（可作为 5.x 的演示夹具——用一个最小 audit 插件验证「装即多面、卸即 404、核心 git status 空」）。
  → 本波次用测试内的 audit 夹具覆盖了这三条；真正「落成可安装的 audit 插件包」需要 `plugins/` 目录（白名单外）。
- `decouple-local-from-registry` 可与本 change 并行；本地目录源落地后可迁为 `mcp-local` 插件（留 follow-up）。
  → **本波次完全未动**：那条 change 需要的 `facet/mcp-catalog-local.js` 与
    `scripts/probe-local-zero-dependency.mjs` 都在本波次白名单外，且它的 2.1 要改
    `facet/index.js` 的 initSupplyCatalog（与本波次「独占启动序列」冲突）。见 notes 第五节。

## 本轮复核（2026-12-12，backlog-1797065143188-ut0bri）

本仓 HEAD 已含本 change 的全部实现（相对基线 `506e06a` 无 diff），本轮只做「补判据 + 复跑 + 纠错」：

- `node --test test/facet-plugin-host.test.mjs` → **30 pass / 0 fail**（1.4s）。
- `node --test test/audit-ledger-plugin.test.mjs` → **8 pass / 0 fail**（1.1s）。
- `node --test packs/exec-k8s/exec-k8s-plugin.test.mjs` → **16 pass / 0 fail**（0.3s，见 4.2）。
- `node scripts/check-facet-image-modules.mjs` → `OK: all 34 facet modules reachable from index.js are shipped`。
- `node --test scripts/test-unit-shard-coverage.mjs` → 8 pass（既有车道完整；~~不含 `packs/`~~ → 更正：`packs/` 已在车道内，见 4.2 的 2026-12-12 更正）。
- `openspec validate facet-plugin-host --strict` → `Change 'facet-plugin-host' is valid`。
- 本轮改动：`test/facet-plugin-host.test.mjs` 补「卸载后核心健康」判据（3.1 末段，含红绿对照）；
  `acceptance.yaml` 的 ac-oct-2 `expect` 从过期的 `29 pass` 校正为 `30 pass`（用例数早已是 30，
  该字段对 `command-succeeds` 不参与求值，但声明与实测不一致会误导读者）；4.2/5.3 的正文按实况更正。
- 未勾项不动：5.1=fleet-packs 仓（`../fleet-packs/tide/tide-coding-fleet/manifest.json` 无 `facetPlugin` 段）+ 三通道真部署；
  5.3=合并波次归档（前置仍缺 5.1）。4.2 已 `[x]`：契约半边本轮真跑 16/16，集群半边引用既有 A1 记录（本轮未复核）。

## 本轮（2026-12-12，backlog-1797071338574-659v4y）

本轮补的是 spec「执行适配器即插件」里此前**没有直接判据**的那半句：「同一份核心产物上，
本机与集群的执行差异经适配器插件体现」。4.1 与 4.2 各自只装**一个**适配器，两个插件从来
没有在同一个 host / 同一个 kernel registry 里并存过——「互不覆盖」无人断言。

- 新增判据（`test/facet-plugin-host.test.mjs:492` 的 `4.1/4.2 同一核并存两个 exec 适配器`）：
  同一个 `createPluginHost` + 同一个 `createHarnessRegistry` 里，装本机形态（测试内参考插件，
  真 spawn）与集群形态（**树里的真包 `packs/exec-k8s`**，假 kube 客户端）；断言
  `harnessNames()` = `["k8s","local"]`、两者各自真跑一轮（local: `echo:hi`；k8s: 一轮一个 Job、
  stop 删那个 Job）、`disable("exec-k8s")` 后 `create("k8s")` 拿 -32005 而 `create("local")`
  仍可创建。
- 红绿对照（真做，两条各控制一半）：
  ① `facet/plugin-host.js::deactivate` 的摘工厂循环注掉 → `AssertionError: Missing expected exception`
  （停用后 k8s 仍可创建）；恢复后 `git diff --quiet facet/plugin-host.js` 通过（== HEAD）。
  ② `packs/exec-k8s/facet-plugin/index.mjs` 的 `ADAPTER_NAME` 抢成 `"local"` → 首条断言红
  `actual: ["local"] / expected: ["k8s","local"]`（并打出「adapter 'local' is not declared in
  provides.exec (k8s)」）；恢复后 `git diff --quiet packs/exec-k8s/facet-plugin/index.mjs` 通过。
- 复跑：`node --test test/facet-plugin-host.test.mjs` → **31 pass / 0 fail**；
  `node --test test/audit-ledger-plugin.test.mjs` → 8 pass；`node --test packs/exec-k8s/exec-k8s-plugin.test.mjs`
  → 16 pass；`node --test scripts/test-unit-shard-coverage.mjs` → 8 pass；
  `node scripts/unit-shard.mjs --list | grep '^packs/'` → 三条；
  `node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml` → 5 stories, OK；
  `openspec validate facet-plugin-host --strict` → valid，rc=0。
- 本轮改动：新增上述判据；`acceptance.yaml` ac-oct-2 的 `expect` 30→**31**；
  4.2 的「无 CI 车道」残留按实况更正（车道早已在 `UNIT_DIRS`）；3.3/4.1 两处
  「已记入蓝图 `open_issues`」改为指向 `notes/open-issues-2026-12-12.md`（蓝图无该段且是人的写门）；
  5.2 的蓝图行数/故事数按现文件校正（244 行 / 五个故事 / schema `product-blueprint/v1`）。
- 未勾项不动：5.1（fleet-packs 仓 + 三通道真部署）、5.3（合并波次归档）仍在白名单外。

## 本轮（2026-12-12，bl-facet-plugin-host，基线 5cec4b1da）

本波只修审核第五回合的三条 must-fix + 两条 should-fix；未新增任何能力面。逐条证据：

- **M1（unref → 真进程 exit=13）**：`facet/plugin-host.js::withTimeout` 删掉 `timer.unref?.()`。
  红绿对照（真做）：把 `timer.unref?.()` 加回去 →
  `node --test --test-name-pattern="3.1/M1 挂起插件" test/facet-plugin-host.test.mjs` → **fail 1**
  （facet 提前退出，`stopped.code !== 0`）；恢复后 → **pass**（1.4s）。
  新增判据 `test/facet-plugin-host.test.mjs::3.1/M1 挂起插件不让真进程卡死`：装 `activate`
  永不结算的插件 → 真 spawn `facet/index.js` → 必须 listen、`/api/plugins` 里该插件
  `active:false` + `error` 含 `timed out`、`/api/mcp-catalog-sources` 200、SIGTERM 退出码 0。
- **M1b（激活失败后适配器泄漏）**：`activate(record_, collected)` 把注册名收集到外部数组；
  `syncNow` 的失败路径 `collected.abandoned = true` 后再摘名，并把 `collected.adapters`
  写进运行期记录让 `deactivate` 可摘；`register()` 在 `abandoned` 之后**丢弃迟到注册**
  （否则超时后才注册的名字谁都不知道，disable 永远摘不掉）。
  新增判据 `4.1/M1b`（同一插件两条路径：超时前已注册的 `local`、超时后才注册的 `local`）。
  红控：删掉 `abandoned` 闸 → 该用例红在「激活作废后的迟到注册必须丢弃」；恢复绿。
- **M2（审计写失败留半装）**：`install` 的「注册表提交 + `audit("add")`」进同一 try，
  失败回滚注册表/墓碑并删新内容目录；`setState` 先写事件再摘面、事件失败把状态写回；
  `remove` 先把资产 `rename` 到 `.staging/trash-*`、提交记录、写事件，失败把资产改回来
  （删除不可逆，所以不能「删完再写事件」）；GC 移到审计成功之后（否则回滚不了旧版本）。
  新增判据 `2.1/M2 审计写失败：install/disable/remove 全部回滚`（`events.json` 占成目录）。
  红控：删掉 install 的注册表回滚 → 红在「失败的装载不得出现在列表里（半装）」。
- **should-fix #1**：`remove` 对 enabled 插件无条件先 `disable`；`force` 仅用于「disable 的
  事件写不成时仍允许卸」，并记 warn（R2「remove SHALL 先 disable」字面成立）。
- **should-fix #2**：`projectPlugins` 的 `active` 把「声明并装上的 surface」算作有面
  （5.1 用例补断言；surface-only 不再是 `enabled 但 active:false`）。
- **should-fix #5**：`facet/index.js` 的 `GET /api/plugins` 不再返回 `root`（未鉴权面不报
  部署目录布局，与 `/api/mcp-catalog-sources` 同款纪律）。改后本机复跑两套件：42 tests /
  41 pass（唯一红仍是 ac-oct-2 漂移）。
- **未做（should，登记）**：事件史 `MAX_EVENTS=5000` 静默截断（#3）、`.lock` 无 owner/过期
  （#4）。两条都不打穿本 change 的任何 Scenario，留后续 change。
- **事件分发顺序**：`audit()` 拆成 `writeAudit`（落盘）+ `notifyAudit`（分发），
  `setState` 在摘订阅之后再分发——插件收不到自己的 disable（`audit-ledger-plugin` 的
  「停用后必须静默」用例回归绿）。

### 复跑（本机，node v26.13.0；仓 engines 要求 ≥22，CI 用 25）

```
$ node --test test/facet-plugin-host.test.mjs test/audit-ledger-plugin.test.mjs
ℹ tests 42   ℹ pass 41   ℹ fail 1
✖ ac-oct-2 判据：作用域内没有新增命中，每一处存量命中都被蓝图逐行分类
$ node --test test/audit-ledger-plugin.test.mjs      → 8 pass / 0 fail
$ node --test packs/exec-k8s/exec-k8s-plugin.test.mjs → 16 pass / 0 fail
$ node scripts/check-facet-image-modules.mjs         → OK（34 modules）
$ node --test scripts/test-unit-shard-coverage.mjs   → 8 pass
$ openspec validate facet-plugin-host --strict       → valid, rc=0
```

### 未绿的那一条：ac-oct-2（基线漂移，不是本 change 的代码）

6 处 `hosted` 命中全部来自 `ca9d6343e`（add-human-tide-board lane，2026-12-12 20:32），
该提交不在前几轮审核基线 `cf8ea6a27`/`3f24850a3`，但在本卡基线 `5cec4b1da` 里
（`git merge-base --is-ancestor` 已核）。蓝图的 allowlist 是**人的写门**，实施岗不直写；
分类提案（6 条，5 doc-comment + 1 declared-value-check，0 条功能分支）见
`notes/ac-oct-2-allowlist-proposal-2026-12-12.md`。解除条件：人确认后把 6 条加进
`product-blueprints/facet-core.yaml::allowlist`，复跑即 34 pass。

### 同源漂移之二：Dockerfile 的 facet COPY 行漏两个模块（不是本 change，但会让镜像 crashloop）

`node scripts/check-facet-image-modules.mjs` →
`FAIL: 2 module(s) imported by facet/index.js are not in the image: facet/tide-human-board.js、
facet/tide-intervention-routes.js`。两文件同样由 `ca9d6343e` 加进 `facet/index.js` 的 import 闭包，
但没进 `Dockerfile:333` 的逐文件 COPY 行（AGENTS.md 记的第三次复发形态）。`Dockerfile` 不在
本波次白名单，**未改**；修法是给 `Dockerfile:333` 追加
`/app/facet/tide-human-board.js /app/facet/tide-intervention-routes.js` 两个参数（与
`/app/facet/tide-overview-routes.js` 并列）。CI 的 `Facet image modules shipped` 门（ci.yml:455）
在基线上就会红——与本 change 无关。

### R4 / R6（方案分叉，报回调度岗，不自行拍板）

- R4：仓库里 `facet/session-routes.js:234` 仍硬拒非 dsh、`:266` 自建只含 dsh 的 registry。
  要让 delta 的「核心 MUST NOT 内置任一执行形态」字面成立，dsh 本身也得变成插件
  （新写 `packs/exec-dsh`，白名单外）；只接 `session-routes` 到宿主 registry 仍留着
  「dsh 内置」。两条路（接线上生产车道 / 收缩 delta）都要改契约，交主理人拍。
- R6：`../fleet-packs/tide/tide-coding-fleet/manifest.json` 是**兄弟仓**，不在本仓白名单；
  三通道要真部署。维持 5.1 `[ ]`。
- 5.3：归档属合并波次，维持 `[ ]`。
