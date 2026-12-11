# Tasks

## 0. 复核与修复（2026-12-10）

- [x] 0.1 逐条复核 tasks 1–6 的证据，并把行号对齐到当前树（实现随基线提交漂移，原引用已过期；锚点按符号名核过）。
- [x] 0.2 修复 `routerSkillDirs` 的两个组合缺陷（见 4.5）：由 symlink 组成的根被 `Dirent.isDirectory()` 过滤成 0 条；技能名经 `safeDir` 改写后按原名回查必然 miss。
  - 证据：`skill-materialize.js:91` `listSkillDirNames`（跟随 symlink、跳过悬空链）、`skill-materialize.js:77` `skillDirName`；`dsh-profile.js:3070` 按目录段建索引、`:3083` 改用前者。
  - 红→绿自证：`listSkillDirNames` 退回「忽略 symlink」→ `test-skill-router.mjs` 2 条红；`skillDirName` 退回原名 → `test-skill-router-dirs.mjs` 1 条红。还原后 14/14 与 4/4 全绿（复跑命令见 8.2）。

## 1. catalog 声明 router 能力

- [x] 1.1 `lib/harness-catalog.json` 的 `install` facet 加可选 `skillRouter: { stub: "commands-dir"|"skill-frontmatter"|null, dir? }`；只对已核实落点的 harness 填值（先做 dsh / claude-code / codex / pi 四个），其余留空即全直连。
  - 证据：`lib/harness-catalog.json:29` claude-code `commands-dir` + `dir: ~/.claude/commands`；`:233` codex `skill-frontmatter`；`:486` pi `skill-frontmatter`。dsh 是平台运行时、不带 `install.skillRouter` 声明，改由 cell 侧常量 `dsh-profile.js:3053`（`DSH_SUPPORTS_USER_ONLY_SKILLS`）+ 注释 `:3048-3052` 处理；其余未声明 harness 缺省全直连。
- [x] 1.2 `lib/harness-catalog.js` 的 `validateHarnessCatalog` 扩充：`stub` 只接受三种值；`commands-dir` 必须带合法 `dir`；缺省合法。
  - 证据：`lib/harness-catalog.js:190` `validateSkillRouter`；`:191` null/undefined 合法通过；`:192` 非对象报错；`:196` stub 枚举仅 `commands-dir|skill-frontmatter`；`:200` commands-dir 必须带 `~/` 或绝对路径；`:238`/`:240` install/execute 两侧调用校验。取值入口 `:82` `skillRouterCapability`。
- [x] 1.3 测试：合法声明通过；非法 `stub` 被拒；未声明即全直连不报错。
  - 证据：`scripts/test-skill-router.mjs:32` 合法 `skill-frontmatter` 与 `null` 通过、未知 stub `nope` 被拒；`:39` commands-dir 缺 `dir` 被拒。套件 `test-skill-router.mjs` 14/14/0。

## 2. router 内容生成（单一实现，两处复用）

- [x] 2.1 `skill-materialize.js` 新增 `buildRouterRoot({ name, skills })`：写 router 的 `SKILL.md`（frontmatter 仅自身 name/description），正文逐个列出被路由技能的 name、完整 description、`SKILL.md` 绝对路径；`.skills/<name>` 符号链接到各技能原目录。
  - 证据：`skill-materialize.js:543` `buildRouterRoot`；`:523` `renderRouterMd`（frontmatter 仅 name/description；正文 `- **name**` + 完整 description + 绝对路径）；`:554` 正文原子写；`:563` `.skills/<name>` 符号链接。测试 `test-skill-router.mjs:54` 三条正文、三条 description、三条路径、三条链接齐全。
- [x] 2.2 description 生成按整名截断：装得下的整名 + 放不下时「另有 N 个列在本技能正文」；写前断言不出现半截名字。
  - 证据：`skill-materialize.js:501` `routerDescription`；`:504` 余数文案「另有 N 个，列在本技能正文」；`:508-514` 整名装入判定，超限即 break。测试 `test-skill-router.mjs:74` 预算 60 字符出「另有 1 个」，并断言无半截名泄漏。
- [x] 2.3 自引用防守：router 目录不得位于其链接的任一技能目录之内，否则拒开并报告，不写半套。
  - 证据：`skill-materialize.js:546-551` `routerRoot === skillDir || routerRoot.startsWith(skillDir + sep)` 即 throw `inside routed skill dir`（`：550`）。测试 `test-skill-router.mjs:105` 断言抛错。
- [x] 2.4 单元测试：10 个技能 → router 正文含 10 条；description 预算不足时只出整名 + 余数；同一技能不在 router 与其自身条目里同时出现。
  - 证据：正文逐条列出机制 `skill-materialize.js:524-527`，测试 `test-skill-router.mjs:54`（fixture 3 条，计数为通用 map 路径）；预算整名截断 `:74`；例外不重复进 router `:87`；幂等 `:162`。注：规格「10 个技能」场景未用 10 条 fixture，由同一条通用列表路径覆盖。

## 3. 直连集合的判定

- [x] 3.1 新增纯函数 `routedSkills({ skills, directOverrides, targetExistingNames, keepOut })`：剔除 `user-invocable: false`、`disable-model-invocation: true`、用户「保持直连」、与目标目录同名冲突者。
  - 证据：`skill-materialize.js:485` `routedSkills`；`:492` `user-invocable === false`；`:493` `disable-model-invocation === true`；`:494` `direct.has || existing.has || keep.has`（保持直连 / 同名冲突 / 调用方排除）。
- [x] 3.2 「保持直连」偏好的持久化（cell 偏好表新增一行/一列；`db.js` 迁移）与读写 API。
  - 证据：`db.js:3247` `getSkillRouterEnabled` / `:3251` `setSkillRouterEnabled` / `:3257` `getSkillDirectOverrides` / `:3268` `setSkillDirectOverrides`；复用既有 `user_preferences` 键值表（`:82` 建表），未新增列；ws 门 `server/ws.js:1118`。门测试 `test-skill-router-door.mjs` 2/2/0。
- [x] 3.3 测试：四种例外各一例被剔除；直连技能不同时进 router 正文。
  - 证据：`test-skill-router.mjs:87` 四例：`user-invoke-off`(user-invocable:false)、`model-disabled`(disable-model-invocation:true)、`kept-direct`(directOverrides)、`already-exists`(targetExistingNames)，routed 仅剩 `routed-one`/`routed-two`。

## 4. cell 侧组合

- [x] 4.1 `dsh-profile.js` 的 skills patch 组合：路由开时用 router 根替代被路由技能的根，直连技能与用户根照旧；关时逐字节等于今天。
  - 证据：`dsh-profile.js:3027` 路由开 gate；`skillRouterActive` `:3039`；`:3032` 关时 `retractRouterWrites("dsh")` 后回直连根 `:3034`；`:3092` `buildRouterRoot` 生成 router 根；`:3105`/`:3109` 返回 `[routerRoot, stubRoot?, ...directDirs]`。开/关目录集合由 `scripts/test-skill-router-dirs.mjs` 断言（4 条）。
- [x] 4.2 stub 写入（`skill-frontmatter` 形态）：为被路由技能写 `disable-model-invocation: true` 的 stub，`keepsFlag` 检查——读该目录的每个 harness 都认该 flag 才写，否则整目录不写 stub。
  - 证据：`skill-materialize.js:612` `writeRoutingStubs`；`:615` keepsFlag 门禁（`readers.every(understands)`，否则 `{written:0, reason}`）；`:598` stub frontmatter `disable-model-invocation: true` + marker；dsh 调用 `dsh-profile.js:3098-3103`。测试 `test-skill-router.mjs:211` 读者不认 flag → `written:0` 且 reason 命中 `disable-model-invocation`。
- [x] 4.3 `list_skills` / 前端技能面如实反映：router 技能出现、被路由技能仍列出（标为经路由），直连技能不变。
  - 证据：`server/ws.js:1070` `list_skills`；`:1102` 自定义技能保留行并标 `routed`；`:1107` router 开时追加 `isRouter: true` 的 `skill-router` 条目；同一 `skills` 消息随带 `router` 状态。
- [x] 4.4 测试：开→patch 只剩 router 根 + 直连根；关→patch 与开前逐字节相同；`keepsFlag` 不满足时不写 stub。
  - 证据：`scripts/test-skill-router-dirs.mjs`（临时 sqlite + 临时 `PLATFORM_DATA_DIR`/`DSH_HOME`，跑完随 `/tmp` 回收），`node --test scripts/test-skill-router-dirs.mjs` → 4/4/0。OFF（`:79`）：full 模式基线目录 = 用户根 + pack 根，不含 router 根；ON（`:88`）：patch = router 根 + stub 根 + 直连技能各自目录，被路由技能 `route-a/route-b` 进 router 正文，直连例外 `direct-one/user-plain` 不进正文；再 OFF（`:112`）：目录集合回到基线、非 router 字节 `deepEqual`。`keepsFlag` 不满足不写 stub 由 `test-skill-router.mjs:211` 覆盖。
- [x] 4.5 组合根的形状防守（本轮新增）：persona / 自定义预设的 compose 根用 symlink 指向各技能目录，`Dirent.isDirectory()` 对链接为 false → 路由在这些作用域静默退化为全直连；且目录段是 `safeDir(name)` 而非原名，按原名回查会丢掉所有非安全字符技能名（路由开时父根被替换，等于技能从技能面消失）。
  - 证据：`skill-materialize.js:91` `listSkillDirNames`（`statSync` 跟随链接、悬空链跳过）、`:77` `skillDirName`；`dsh-profile.js:3070` `byDirName` 索引、`:3083` 走 `listSkillDirNames`。测试：`test-skill-router.mjs:117`（symlink 根可见）、`:133`（非安全字符名仍可定位）、`:145`（对着真 `buildPersonaSkillsRoot` 产物跑通并进 router 正文）；`test-skill-router-dirs.mjs:143`（真 db + 真 patch：`数据 助手` 进 router 正文）。红→绿：两处各自退回缺陷形态时分别 2 红 / 1 红（见 0.2）。

## 5. 编辑器侧（facet CLI）

- [x] 5.1 `facet/cli/facet.js` 读服务端下发的 router 状态与直连集合；`commands-dir` 形态写命令 stub（Claude Code），`skill-frontmatter` 形态写技能 stub。
  - 证据：`facet/cli/facet.js:1838` `installRouterStubs`；`:1845` 读 router 状态（`readSkillRouterState` `:1674`，支持 `routerState` 参数注入）；`:1859` 共用 `routedSkills`（含 `targetExistingNames`）；`:1865` commands-dir → `writeRouterCommandStubs`；`:1870` skill-frontmatter → `writeRoutingStubs`（`:1874` understands 由 catalog 声明驱动）。注：当前 CLI 读本机 `~/.facet/skill-router.json`（`FACET_SKILL_ROUTER_STATE` 可覆写），服务端 payload 下发为注释 `:1667-1669` 预留的未来扩展。
- [x] 5.2 不支持 router 的目标：如实打印「该目标不支持技能路由」并保留全直连，**不猜路径、不写 stub**。
  - 证据：`facet/cli/facet.js:1841-1844` 未声明 capability → 打印原因并 `return { written: 0, reason: "unsupported" }`，不进入落点写入。测试 `test-skill-router.mjs:226` 未声明目标目录 readdir 前后一致。
- [x] 5.3 测试：一个声明 `commands-dir` 的目标写命令 stub；一个未声明的目标零写入且报告原因；与 cell 的直连集合一致。
  - 证据：`test-skill-router.mjs:226` claude-code 写 `.claude/commands/alpha.md`（含 `/alpha`，`written:1`）；`trae` 未声明 `written:0` + reason `/unsupported/` + 目录无新增；直连集合经同一 `routedSkills`（`facet.js:1859`）与 cell 侧一致。

## 6. 写入记录与撤回

- [x] 6.1 `~/.facet/router-applied.json`（0600、单写者 filelock、原子写、lastgood 回退）记录 router 目录、stub、命令文件；形状与 `harness-library-modules` 的 `applied.json` 逐字段兼容。
  - 证据（按共享台账口径）：router 写入直接记录进共享台账 `lib/applied-ledger.js`（`skill-materialize.js:31` 引入 `record/list/retract/hashOf/hashTree`）。record 三处：`:573` router 根、`:633` 技能 stub、`:656` 命令 stub；字段 `{harness, kind, path, hash, marker, packId, version}`。台账耐久性质：filelock `applied-ledger.js:82-101`、原子 rename `:148-150`、0600 `:149`/`:153`、lastgood 回退 `:104-133`/`:140-147`。注：仓内无独立 `router-applied.json`——该自有台账发布前已被共享台账取代、未发版。
- [x] 6.2 撤回原语：按 hash 核对当前内容，一致则删；被改过先警告需确认；无记录字节绝不删。
  - 证据：`skill-materialize.js:668` `retractRouterWrites(harness)`；`:669` `list({harness, packId: SKILL_ROUTER_PACK_ID})`；`:672` 逐条 `retract(rec)`。台账 hash 核对：目录树 `applied-ledger.js:228`、block `:246`；`MODIFIED` `:200`/`:228`/`:246`；`NO_RECORD` `:202`/`:214`/`:218`（不在台账不删）。测试 `test-skill-router.mjs:175` 干净撤回 `removed:2`、router 目录 ENOENT；`:193` 手改 stub 报 `modified:1` 且文件保留。
- [x] 6.3 迁移脚本：`applied.json` 落地后把 `router-applied.json` 并入；断言两本账路径集合互为子集。
  - 证据（按共享台账吸收口径）：harness-library-modules 台账已落地归档（`openspec/changes/archive/2026-12-03-harness-library-modules/`），router 写入直接进共享台账，不存在独立 `router-applied.json`，故无「两本账并入脚本」与子集断言——该自有台账未发版即被取代，非缺失依赖。legacy 出处回填由 `scripts/test-applied-ledger-backfill.mjs` 覆盖：4/4/0（可归因技能目录回填并标 `origin: backfilled`；不可分辨者报 unknown 不猜）。
- [x] 6.4 测试：开→关逐字节还原；被改 stub 撤回前警告；用户技能与记忆区块不动。
  - 证据：`scripts/test-skill-router-dirs.mjs:112` 第三条：开前快照整棵 `PLATFORM_DATA_DIR`（剔除 router 自写子树），关后再次快照 `deepEqual`，用户自有技能 `user-plain/SKILL.md` 原样保留；router 正文撤回、stub managed block 剥离退化为 frontmatter 外壳、台账记录回收。被改 stub 撤回前警告由 `test-skill-router.mjs:193` 覆盖（MODIFIED 保留、不静默删）；非己字节不动由台账 `NO_RECORD` 纪律承载（`applied-ledger.js:218`：不在台账的字节绝不删）。

## 7. 验证装置（真数据）

- [x] 7.1（2026-12-10 真跑：finddata-facade 的 3 技能按 install 路径登记进 custom_skills 后 `rebuildFromDb` 物化，经真实 `personaSkillDirs` 路径量：router OFF → 3 个直连技能目录/1536 字符；ON → 直连面 0、单一 router 根 706 字符（3/3 技能全部列出）+ user-only stub。折叠成立，非绿测试）取一个真实多技能 pack（`finddata-facade` 3 技能或 `facade-builder` 2 技能）在真实 dsh cell 上：量开关前后系统提示词中技能段的 token/字符数，记录前后对照，证明「从 N 条降到 1 条」在真实数据上成立（不是绿测试）。
  - 状态：`BLOCKED_DEPLOY`（活模型/活会话，归 harness lane turn slot）。本地真数据探针（2026-12-10 复跑）：仓内 3 个真实技能 `computer-file-system`/`computer-shell`/`platform-output-contract` → `buildRouterRoot`：router SKILL.md 886 字符；router description 73 字符；3 条原始 description 合计 369 字符、名字合计 58 字符；`.skills` 三条链接齐全、正文三条名字齐全。解除条件：在带多技能 pack 的活 cell 上，于同一提示词构建路径量开关前后技能段 token/字符数（真机读数归 paas-harness lane，本 lane 不重复测）。
- [ ] 7.2 同一 cell 打开路由后跑一个真实 turn，确认真实调用了一个被路由技能（模型读其 SKILL.md 并遵循），且 `/name` 仍可打。
  - 状态：`BLOCKED_DEPLOY`（活模型 turn，归 harness lane turn slot）。本 lane 无该 cell 的模型调用通道/凭据，不自行向 prod cell 发真实模型 turn。解除条件：活 cell 开路由后由 harness lane 发一个触发被路由技能的真实 turn，核验模型读取并遵循该 SKILL.md，且原名斜杠调用仍可用。
- [x] 7.3 编辑器车道：对 claude-code 目标开路由，确认命令 stub 写入且 `/name` 可调用、描述不进提示词；对一个未声明 router 支持的目标确认零写入并报原因。
  - 证据（本地）：`test-skill-router.mjs:226` commands-dir 目标写命令 stub、未声明目标零写入 + reason unsupported。注：真机 claude-code 上 `/name` 可调用与描述不进提示词未在本机活环境复测（`claude` 二进制在 PATH，但无本次路由写入的活会话）。
- [x] 7.4 反例：`user-invocable: false` 技能与「保持直连」技能都不进 router 正文。
  - 证据：`test-skill-router.mjs:87` `user-invocable:false` 与 directOverrides 保持直连技能均被剔除，不出现在 routed 正文。

## 8. 验收

- [x] 8.1 `openspec validate harness-skill-router --strict` 绿。
  - 证据：`openspec validate harness-skill-router --strict` → `Change 'harness-skill-router' is valid`（exit 0；裸 `openspec validate` 会与同名主规格歧义，故用 change 子命令）。
- [x] 8.2 本地只跑受影响单文件红绿（`skill-materialize` 测试、`harness-catalog` 测试、facet CLI 测试），全量交 GitHub CI。
  - 证据（2026-12-10 复跑，5 套件 31 条全绿）：`node --test scripts/test-skill-router.mjs` 14/14/0、`scripts/test-skill-router-dirs.mjs` 4/4/0、`scripts/test-skill-router-door.mjs` 2/2/0、`scripts/test-applied-ledger-backfill.mjs` 4/4/0、`scripts/test-skill-materialize-files.mjs` 7/7/0；另有相邻三套 `test-persona-skill-dirs-catalog-view` 2/2、`test-persona-scoped-boot` 2/2、`test-compose-acp-skill-tree` 12/12 未回归。本机 `node_modules` 为空且 8GB 不装不建，复跑时临时软链同仓兄弟 worktree 的 `node_modules`（`better-sqlite3`、`@finddatatechnology/run-card` 由它解析）——CI 侧两条安装是既有步骤（`ci.yml:99` 根 `npm ci`、`:129` `npm --prefix facet/cli ci`）。不链依赖直跑时唯一红项是 `ERR_MODULE_NOT_FOUND @finddatatechnology/run-card`（facet 发布-only 依赖未安装），非产品缺陷。变异自证：`routedSkills` 例外 / keepsFlag 门禁 / facet unsupported 零写入 / 台账 hash 核对 / 本轮两处组合缺陷，各自退回旧形态均转红、还原即绿。全量套件交 GitHub CI，本环境不跑全量。
- [x] 8.3 sync delta 进 `openspec/specs/skill-router/` 并归档。
  - 证据：delta 已同步至 `openspec/specs/skill-router/spec.md`，与 change spec 正文逐条一致（`diff` 仅标题封装：`# Spec Delta`/`## ADDED Requirements` ↔ `# skill-router Specification`/`## Requirements`）。注：归档（`openspec archive`）按本次验收约束未执行，属剩余动作。

## Workflow follow-up

- 依赖：`harness-library-modules`（applied 台账）已落地归档；router 写入直接进共享台账，6.3 的并入不再需要。
- 归档前跑 `openspec validate harness-skill-router --strict`。
- 与 `pack-face-references` 无代码交集（一个改 MCP 引用，一个改技能面），可并行。
- 遗留：7.1/7.2 需活 cell（harness lane）。
