# Tasks

## 1. init 子命令

- [x]1.1 `facet/cli/facet.js` 加 `init` 子命令：`--repo <dir>`（默认当前目录）、`--goal "..."`、`--out <dir>`、`--factory tide|default`、`--force`。（`--force` 由全局布尔解析接管（`facet.js` 的 `a === "--force"`），`init` 的用法行与 `INIT_USAGE` 都带上 `[--force]`；`writeInitDrafts` 只在 `opts.force === true` 时覆盖。**帮助表只加在用法行**：`cmd.init.flag.<n>.desc` 在 `facet/cli/locales/en/cli.json` 里按下标配对，插一行会让 `--json` 的描述错位成 `--force` 的（实测），故不新增 flag 行。复跑：`node facet/cli/facet.js help init` → 用法行含 `[--force]`、`--json  Structured report` 未错位。）
- [x] 1.2 扫仓前取远端 main 基线（`git -C <repo> fetch && rev-parse origin/main`），缺口判定基于远端。（`initRun` 的 `fetch origin +refs/heads/main:refs/remotes/origin/main` → `rev-parse --verify origin/main` → `ls-tree origin/main`；复跑 `node --test facet/cli/init.test.mjs` 18/18，含真实 git 的「本地落后 + 本地漂移」负例。真仓实测：本仓扫描 = `origin/main @ d7354a93fa`，10597 个跟踪文件。）

## 2. 会话产出

- [x] 2.1 用 C1 内核会话运行层起构造师/提案岗会话，喂"扫这个仓、按 tide proposer 纪律立草稿"。（`facet/cli/facet.js` `draftWithFactory`：`resolveProvider` → `resolvePackForCmd(packId)`（从 `installed.json` 的安装行取 manifest 快照，**离线**；先前直接 `preparePackTurn({packRef})` 会去市场取包、没有 registry 端点时报 `Failed to parse URL`——已修）→ `preparePackTurn({pack})` → `openLocalSession`（createSession + dsh）→ `session.turn(prompt)`；工作区 `~/.facet/init-workspace` 私有目录，会话读不到也写不到目标仓（D2 用布局保证）。提示词 = `buildInitDraftPrompt`：远端基线 commit/文件数/openspec 根、已有 changes + 归档 + specs（反重复）、WIP 闸 6、v2 方言、只产草稿。成熟仓的归档有 1069 条，列表按 60/120/60 截断（`…（共 N 个，其余未列出；重名由机器闸兜底）`），实测最坏仓 prompt = **2314 字**；重名由 `initNameCollisions` 兜底，不靠列表全列。）
- [x] 2.2 收集产出：蓝图 draft（v2 方言）+ 一批 change 草案（proposal/specs/tasks）。（会话只被允许回一个 JSON 信封 `{blueprint, changes[]}`；`parseInitDrafts` 纯函数解析并逐条校验：kebab-case 名、files 为相对 posix 路径（拒 `..`/绝对/反斜杠/`.` 段）、必含 proposal.md + tasks.md + `specs/<cap>/spec.md`、内容非空、重名拒绝、0 个 change 拒绝、括号不配对/非 JSON 各有专名。`initDraftFiles` 加 `.openspec.yaml`（schema + created），staging 与落盘共用同一份字节（缺末行换行时补一个，别的不动）。）
- [x] 2.3 依赖缺失（构造师 pack 未装）时明确报错，不静默降级。（`init.test.mjs` 锁住「零 git 调用、指名 packId、不静默降级」；真机复现：`FACET_HOME` 指到没有安装记录的 home 时，`--factory tide` 在 fetch 前就报 `factory pack 未安装 … 安装：facet install O30LA92kq1D5uuNIBGKsZQ`。）

## 3. 校验与交付

- [x] 3.1 每个 change 草案跑 `openspec validate --strict`；蓝图草案跑既有蓝图校验链；未过不交付。（change：`stageInitDrafts` 在临时 openspec 工程（`mkdtemp(facet-init-drafts-*)`，带目标仓 `config.yaml` + `specs/`，故 MODIFIED delta 也能对着真基线判）盖章后 `openspec validate <id> --strict --json --no-interactive`，判决复用 `server/tide-gate-probes.js` 的 `openspecVerdict`（只认 item.valid；exit code 不算数），ENOENT 明报 `openspec CLI 不在 PATH`。蓝图：`validateBlueprintDefault` 动态 import `server/blueprint-validate.js`（parseFleetTemplate → validatePackManifest → 工具面），import 失败即「既有蓝图校验链不可用」→ 未判定不交付。`foldInitVerdicts` 把两路发现折成一条交付决定：pass 才放行，**unknown（CLI 缺失/超时/非 JSON）与 fail 同权阻断**；写盘在全部判绿之后，一个红即整批不落盘。）
- [x] 3.2 只写草稿（`--out` 目录或既有草稿池），不直接批准/铸造/上架/实例化。（`writeInitDrafts` 是唯一写路径：两阶段（先查全部目标再写，半成品草稿池比没写更糟）、已存在默认不覆盖（`--force` 才覆盖）；产物=`blueprint.json` + `changes/<id>/…`（openspec 布局，`cp -r` 即入仓）。命令内无任何 market/approve/cast/publish 调用；`report.drafts.landed` 恒 false。）

## 4. 验收

- [ ] 4.1 对一个真实仓跑 `facet init`，产出过 `--strict` 的 change 草案 + 被蓝图校验接受的 draft，且市场/实例化路径无新对象。**BLOCKED(upstream-provider-down)**：2026-12-10 复核——`openspec` 2.1.0（`/opt/homebrew/bin/openspec`）、构造师 pack v32、蓝图链可加载，旧前提（CLI/pack 缺失）确实都不在了；`--factory` 的接线也已修到能起会话：`facet init --repo . --factory tide --goal … --out /tmp/facet-init-real` 实测走到 `turn ended without any assistant output (model unavailable or refused)`，`/tmp/facet-init-real` **不存在**（零写盘、fail-closed）。根因在平台 router：用 `resolveProvider` 解析出的真实键直打 `POST router.finddatatech.cloud/v1/messages` → **HTTP 503** `{"error":{"message":"Service temporarily unavailable","type":"api_error"}}`（同日更早一次探测是 401 INVALID_API_KEY，说明网关活着但模型面不可用）。解除条件：router 恢复后重跑 `facet init --repo <真仓> --factory tide --out <dir>`（注意 `FACET_HOME` 要指到装了构造师 pack 和 provider 的那个 home）。
- [x] 4.2 对本地落后树跑，仍以远端 main 判定（负例验证）。（`facet/cli/init.test.mjs` 「real git: a stale origin/main is refreshed and the diverged local tree is ignored」：本地先落后一个 commit、再本地删文件 + 留未跟踪文件，报告 fileCount/sha 仍取远端；本波复跑 18/18 绿。）
- [x]4.3 `openspec validate facet-init-pack-factory --strict` 通过。（本波实跑：`openspec validate facet-init-pack-factory --strict` → `Change 'facet-init-pack-factory' is valid`。先前那条「本机无 openspec CLI」已不成立——CLI 在 `/opt/homebrew/bin`，只是不在默认 PATH 上。）

## 5. 验证与 Follow-up

- [x] 5.1 `node --test facet/cli/init-drafts.test.mjs` —— 24/24。（纯函数：prompt 契约、信封解析与 12 类拒绝、路径逃逸、重名、判决折叠、写盘两阶段/`--force`；端到端：`initRun` 注入假会话 + 假校验器，真 fs 断言「绿则 5 个文件、红/unknown 则 --out 不存在」；真 exec：PATH 上假 `openspec` 证明调用是 `validate <id> --strict --json --no-interactive`、cwd 是 staging 且带目标仓 config/specs；真 git：目标仓 `git status --porcelain` 为空。复跑：`node --test facet/cli/init-drafts.test.mjs facet/cli/init.test.mjs` → 42/42，node 22.23.5 与 26.13.0 都绿。）
- [x] 5.2 **测试不在 CI 的 unit 分片里**（已修：测试在 `facet/cli/init-drafts.test.mjs`，`scripts/unit-shard.mjs:83` 的 `{ dir: "facet/cli", test: f => f.endsWith(".test.mjs") }` lane 覆盖它。复跑：`node scripts/unit-shard.mjs --list-runnable | grep facet/cli/init-drafts` → 命中。）
- [ ] 5.3 真模型起草的提示词调优（一次成型率、信封遵从率）需要 provider 与构造师 pack 的实跑数据；本波只钉住「不接受什么」，未标定「多常被接受」。（本波新增可测的一侧：最坏仓 prompt 从无界 1069 条归档压到 **2314 字**；仍缺「真模型回的信封长什么样」——router 503，见 4.1。解除后可先用 `--json` 报告里 `drafted` 是否为空 + 报错文本分类（未返回文本 / 没有 JSON / 缺件 / 重名 / 未过校验）做一次成型率统计。）
- [ ] 5.4 **npm 包里的 `--factory` 会 fail-closed**：`scripts/build-facet-cli.mjs` 只 bundle `facet.js + lib/*`，`server/blueprint-validate.js`（经 `llm-providers.js → db.js → better-sqlite3`）与 `server/tide-gate-probes.js` 不进 `dist/`。两处动态 import 刻意用 `new URL(…, import.meta.url).href` 而非字面量，避免 esbuild 把 `better-sqlite3` 拖进 bundle 弄坏 `npm pack`；代价是发布包的 `facet init --factory` 会明报「既有蓝图校验链不可用」/「openspec 判决器不可用」并零写盘（正是 `validateBlueprintDefault` 与 `openspecValidateDefault` 的 catch 分支）。解除：要么把蓝图链抽成不碰 db 的纯子集随 bundle 发布，要么让 CLI 调 studio 的校验路由——两者都要独立 change（本 change 的白名单不含 `scripts/`）。
- [x] 5.5 **`facet/cli/init.test.mjs` 在 CI 的 en locale 下 4 红（基线缺陷，非本波引入）**（已修：测试顶部 `setLocale("zh-CN")` 用 i18n 的测试缝钉住语言。本波复跑：`env -u FACET_LANG -u LC_ALL -u LANG node --test facet/cli/init.test.mjs facet/cli/init-drafts.test.mjs` → 42/42。）
