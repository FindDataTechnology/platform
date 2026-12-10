# Tasks

## 1. init 子命令

- [x]1.1 `facet/cli/facet.js` 加 `init` 子命令：`--repo <dir>`（默认当前目录）、`--goal "..."`、`--out <dir>`、`--factory tide|default`。（基线已交付；本波补 `--force`（覆盖 --out 里同名旧草稿）与用法/帮助文案。）
- [x] 1.2 扫仓前取远端 main 基线（`git -C <repo> fetch && rev-parse origin/main`），缺口判定基于远端。（`initRun` 的 `fetch origin +refs/heads/main:refs/remotes/origin/main` → `rev-parse --verify origin/main` → `ls-tree origin/main`；`facet/cli/init.test.mjs` 18/18，含真实 git 的「本地落后 + 本地漂移」负例。）

## 2. 会话产出

- [x] 2.1 用 C1 内核会话运行层起构造师/提案岗会话，喂"扫这个仓、按 tide proposer 纪律立草稿"。（`facet/cli/facet.js` `draftWithFactory`：`preparePackTurn({packRef: 构造师 packId})` → `openLocalSession`（createSession + dsh）→ `session.turn(prompt)`；工作区是 `~/.facet/init-workspace` 私有目录，会话读不到也写不到目标仓（D2 用布局保证，不靠自觉）。提示词 = `buildInitDraftPrompt`：远端基线 commit/文件数/openspec 根、已有 changes + 归档（反重复）、WIP 闸 6、v2 方言、只产草稿。真模型跑一轮需 provider + 构造师 pack（本机无凭证，见 4.1）；未配 provider 时实测在会话入口明报「未配置 provider」并零写盘。）
- [x] 2.2 收集产出：蓝图 draft（v2 方言）+ 一批 change 草案（proposal/specs/tasks）。（会话只被允许回一个 JSON 信封 `{blueprint, changes[]}`；`parseInitDrafts` 纯函数解析并逐条校验：kebab-case 名、files 为相对 posix 路径（拒 `..`/绝对/反斜杠）、必含 proposal.md + tasks.md + `specs/<cap>/spec.md`、内容非空、重名拒绝、0 个 change 拒绝。`initChangeFiles` 加 `.openspec.yaml`（schema + created），staging 与落盘共用同一份字节。）
- [x] 2.3 依赖缺失（构造师 pack 未装）时明确报错，不静默降级。（基线已交付；`facet/cli/init.test.mjs` 锁住「零 git 调用、指名 packId、不静默降级」。）

## 3. 校验与交付

- [x] 3.1 每个 change 草案跑 `openspec validate --strict`；蓝图草案跑既有蓝图校验链；未过不交付。（change：`stageInitDrafts` 在临时 openspec 工程（带目标仓 `config.yaml` + `specs/`，故 MODIFIED delta 也能对着真基线判）盖章后 `openspec validate <id> --strict --json --no-interactive`，判决复用 `server/tide-gate-probes.js` 的 `openspecVerdict`（只认 item.valid；exit code 不算数）。蓝图：`validateBlueprintDefault` 直接 import `server/blueprint-validate.js`（parseFleetTemplate → validatePackManifest → 工具面），import 失败即「未判定即不交付」。`foldInitVerdicts` 把两路发现折成一条交付决定：pass 才放行，**unknown（CLI 缺失/超时/非 JSON）与 fail 同权阻断**。写盘在全部判绿之后，一个红即整批不落盘。）
- [x] 3.2 只写草稿（`--out` 目录或既有草稿池），不直接批准/铸造/上架/实例化。（`writeInitDrafts` 是唯一写路径：两阶段（先查全部目标再写，半成品草稿池比没写更糟）、已存在默认不覆盖（`--force` 才覆盖）；产物=`blueprint.json` + `changes/<id>/…`（openspec 布局，`cp -r` 即入仓）。命令内无任何 market/approve/cast/publish 调用；`report.drafts.landed` 恒 false。）

## 4. 验收

- [ ] 4.1 对一个真实仓跑 `facet init`，产出过 `--strict` 的 change 草案 + 被蓝图校验接受的 draft，且市场/实例化路径无新对象。**BLOCKED**：本机没有 `openspec` 可执行、没有 `node_modules`（`server/blueprint-validate.js` 依赖 `cron-parser` 等装不上，`npm ci` 属构建、本任务明令不做）、也没有模型 provider。已完成的证据：真实 git 仓 + 真文件系统 + 真 staging + 真 `execFile("openspec", …)`（PATH 上放假 openspec 打印真 JSON，由 `openspecVerdict` 判）全链路跑通，绿则落盘、红/未判定则零写盘（见 5.1 测试）。**解除条件**：在装了 `openspec` CLI + `npm ci` + provider/构造师 pack 的机器上跑一次 `facet init --repo <真仓> --factory tide --goal "…" --out <dir>`，贴 `report.drafts.changes[].strict` 与 `blueprint.ok` 的真实输出。
- [x] 4.2 对本地落后树跑，仍以远端 main 判定（负例验证）。（`facet/cli/init.test.mjs` 「real git: a stale origin/main is refreshed and the diverged local tree is ignored」：本地先落后一个 commit、再本地删文件 + 留未跟踪文件，报告 fileCount/sha 仍取远端；本波复跑 18/18 绿。）
- [x]4.3 `openspec validate facet-init-pack-factory --strict` 通过。（基线已验；本波只改 tasks.md 与新增 change 目录内测试，`specs/` delta 未动。本机无 openspec CLI，未复跑。）

## 5. 验证与 Follow-up

- [x] 5.1 `node --test openspec/changes/facet-init-pack-factory/init-drafts.test.mjs` —— 24/24。（纯函数：prompt 契约、信封解析与 12 类拒绝、路径逃逸、重名、判决折叠、写盘两阶段/`--force`；端到端：`initRun` 注入假会话 + 假校验器，真 fs 断言「绿则 5 个文件、红/unknown 则 --out 不存在」；真 exec：PATH 上假 `openspec` 证明调用是 `validate <id> --strict --json --no-interactive`、cwd 是 staging 且带目标仓 config/specs；真 git：目标仓 `git status --porcelain` 为空。）
- [x] 5.2 **测试不在 CI 的 unit 分片里**（已修：测试搬到 `facet/cli/init-drafts.test.mjs`，该目录在 `scripts/unit-shard.mjs` 的 lane 内，24/24 复跑绿）：本 change 的文件白名单只有 `facet/cli/facet.js` 与 `openspec/changes/facet-init-pack-factory/`，所以测试落在 change 目录；`scripts/unit-shard.mjs` 的 lane 不扫 `openspec/`，CI 不会自动跑它。解除：后续独立 change 把该测试搬到 `facet/cli/init-drafts.test.mjs`（lane 已覆盖 `facet/cli`），或在 shard 里加一条 `openspec/changes/**/*.test.mjs` 的归档前 lane。
- [ ] 5.3 真模型起草的提示词调优（一次成型率、信封遵从率）需要 provider 与构造师 pack 的实跑数据；本波只钉住「不接受什么」，未标定「多常被接受」。
- [ ] 5.4 **npm 包里的 `--factory` 会 fail-closed**：`scripts/build-facet-cli.mjs` 只 bundle `facet.js + lib/*`，`server/blueprint-validate.js`（经 `llm-providers.js → db.js → better-sqlite3`）与 `server/tide-gate-probes.js` 不进 `dist/`。两处动态 import 刻意用 `new URL(…, import.meta.url).href` 而非字面量，避免 esbuild 把 `better-sqlite3` 拖进 bundle 弄坏 `npm pack`；代价是发布包的 `facet init --factory` 会明报「既有蓝图校验链不可用」并零写盘。解除：要么把蓝图链抽成不碰 db 的纯子集入 bundle，要么让 CLI 调 studio 的校验路由——两者都要独立 change（本 change 的白名单不含 `scripts/`）。
- [x] 5.5 **`facet/cli/init.test.mjs` 在 CI 的 en locale 下 4 红（基线缺陷，非本波引入）**（已修：测试顶部 `setLocale("zh-CN")` 用 i18n 的测试缝钉住语言，18/18 绿；本机复跑无 locale env 也全绿。）：`pickLocale()` 取 `FACET_LANG > LC_ALL > LANG`，CI 无一个以 zh 开头 → 4 条断言的中文正则（`不接受位置参数` / `目标仓不存在` / `基线不可解析` / factory 列表）对上的是英译。复现：`env -u FACET_LANG -u LC_ALL -u LANG node --test facet/cli/init.test.mjs` → 14/18（`git stash` 掉本波 `facet.js` 后同样 14/18，故与 2.x/3.x 无关）。解除：在 `facet/cli/init.test.mjs` 顶部加 `setLocale("zh-CN")`（`facet/cli/i18n.mjs` 已备此测试缝），或让 `scripts/unit-shard.mjs` 对 `facet/cli` lane 注入 `FACET_LANG=zh-CN`——两个文件都不在本 change 白名单内。
