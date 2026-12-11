# Tasks

> 实施环境事实（2026-12-11，tide/cli-exec）：本 worktree **没有 node_modules**（`better-sqlite3` 等原生依赖不可用），且本机 8GB 禁构建——凡需要台账或打包产物的验证，都给出**能在此环境跑的真证据**，并写明哪一段只能由 CI 判。逐条命令与输出见 `notes/implementation.md`。

## 1. C：fallback 链（过渡，先落地）

- [x] 1.1 `scripts/tide.mjs`：抽 `resolveTideScript(name)` 纯函数，按序解析 `HOME_DIR/scripts/<name>` → `path.resolve(REPO, "scripts", name)` → `process.env.TIDE_SCRIPTS_DIR` 下同名；全失抛错并列出三条绝对路径（MUST NOT 裸 Cannot find module） — **verify**: 单测四态——HOME 命中 / REPO 命中 / env 覆盖优先 / 全失报全路径
  - 验证：`scripts/tide.mjs:77`（实现）/ `facet/cli/tide-exec-selfsufficiency.test.mjs:38-99`（四态）。`node --test facet/cli/tide-exec-selfsufficiency.test.mjs` → 4 条 resolveTideScript 用例全绿；全失态断言 `err.code === "TIDE_SCRIPT_NOT_FOUND"`、`err.tried.length === 3`、三条绝对路径都在 message 里、且 message 不以 `Cannot find module` 开头。
  - **实施时的口径裁定**（spec 文内不一致，报调度岗）：spec 的 requirement 正文按 HOME→REPO→env 列序，但同一 requirement 的 `Scenario: 显式覆盖命中` 与 task 1.1 的判据都要求 **env 覆盖优先于 REPO**。实现按**可判红的 Scenario** 取值：`HOME → TIDE_SCRIPTS_DIR → REPO`（显式设置 > cwd 猜测），代码注释写明理由。
- [x] 1.2 三处 exec 调用点（dispatch/pair-repair/env-round）改用 `resolveTideScript` — **verify**: 在源码树中跑全局 CLI `tide env-round --help` 不再报 Cannot find module（或按预期报缺参）
  - 验证：调用点已统一走 `runTideScript`（`scripts/tide.mjs:727 / :813 / :818`），文件兜底即 `resolveTideScript`（`:125-142`，仅当模块 **load 失败** 时使用，脚本自身抛错不重跑）。
  - 运行证据：`node -e 'const {runTideScript}=await import("./scripts/tide.mjs"); await runTideScript("tide-env-round.mjs",["--help"])'` → 打印完整用法、`return code: 0`（旧路径 exec `<pkg>/facet/cli/scripts/tide-env-round.mjs` 必然 ENOENT）。`scripts/tide.mjs env-round --help` 本机仍会先炸台账（`better-sqlite3` 缺失，见文首环境事实），非本 change 引入。

## 2. A1：main(argv) 导出薄壳

- [x] 2.1 `scripts/tide-run-backlog.mjs` 抽 `export function main(argv)`：现有入口逻辑包进该函数、argv 从参数来；`isMain` 薄壳保留转调 `main(process.argv.slice(2))` — **verify**: 直接运行 `node scripts/tide-run-backlog.mjs --changes x --dry-run` 行为与变更前一致；`main([...])` 直调同形
  - 验证：`scripts/tide-run-backlog.mjs:75` 起为 `export async function main(argv = process.argv.slice(2))`，`arg`/`has` 改为闭包读入参（`:76-81`）；所有 `process.exit(n)` 改为 **return n**（共 9 处，`:84/:96/:137/:184/:198/:491/:507/:522/:833`），薄壳在 `:848-861`。
  - 直跑 vs 直调对拍（无台账即可判，early-exit 路径）：`node scripts/tide-run-backlog.mjs` → `--changes is required…`，`CLI_EXIT=2`；`main([])` → 同一行输出，`main([]) returned: 2`，进程 `MAIN_EXIT=2`。逐字节一致。
  - `--dry-run` 全链（含台账建波/关波）本机不可跑：无 `better-sqlite3`（原生 binding 与其他 checkout 的 prebuild ABI 不匹配，实测 segfault，已撤掉临时软链）。这一段由 CI 的 build smoke 判（4.1）。
- [x] 2.2 同 2.1 处理 `tide-pair-repair.mjs` 与 `tide-env-round.mjs` — **verify**: 两脚本直跑与直调各一次对拍
  - 验证：`scripts/tide-pair-repair.mjs:332`、`scripts/tide-env-round.mjs:507` 均改为 `export async function main(argv = process.argv.slice(2))`（两者原本就是 argv 入参，只加导出）。
  - 对拍：`node scripts/tide-pair-repair.mjs --help` → `CLI_EXIT=0`；`main(["--help"])` → `main returned: 0`，前三行输出 `diff` 相同（`PAIR_SAME`）。env-round 同法（`ENV_SAME`）。
  - 入口壳同时修掉一个 **bundle 内自跑** 的坑：原 `isMain` 用 `argv[1] === import.meta.url` 判断，打进 `dist/facet.js` 后两者恒等 → import 即自跑。现加文件名闸（`tide-pair-repair.mjs:596-597`、`tide-env-round.mjs:812-813`），与 `tide.mjs:731-733` 同款。
- [x] 2.3 与 c1 的 `tide-task-plan-and-role-stages` 段落边界确认：本任务只动文件头部导出区与其下方薄壳，不改内部逻辑段 — **verify**: `git diff` 中改动行全在导出区附近；与 c1 分支合并时零冲突（或仅 import 区冲突）
  - 验证：`git diff scripts/tide-run-backlog.mjs` 的改动 = ① import 区 +1 行（`isEntrypoint`）② `:64-81` 入口壳（`main(argv)` 头 + `arg`/`has` 闭包）③ 9 处 `process.exit → return` ④ 文件尾薄壳。**无一行内部逻辑被重写**。
  - c1 在本树尚未实施（`openspec/changes/tide-task-plan-and-role-stages/tasks.md` 的 1.1–6.1 全未勾），故实测冲突面 = 0。分歧点备案：本 change 保留 body 顶格（不做 770 行重缩进），正是为了把 diff 压到导出壳；c1 落地时改内部段落不会与本 diff 相交。

## 3. A2：bundle 内联与 exec 移除

- [x] 3.1 先验证：`scripts/tide.mjs` 对三脚本改 `await import("../../scripts/<name>.mjs")` 后 esbuild 是否全部入图（tide-env-round 已入图为先例；另两个实测） — **verify**: 构建产物 grep 三个 `async "scripts/<name>.mjs"()` 模块各 ≥1
  - 验证（本机不可构建，改为**入图前置条件**的三条真证据 + 交 CI 判产物）：
    1. 三个动态 import 都是**字面量**（`scripts/tide.mjs:110-114`），esbuild 只内联字面量 —— 计算型 specifier 会静默留成运行时 import，正是本缺陷的形状；
    2. 三模块及其传递静态图**全部可解析**：`node -e 'await import("./scripts/tide-{run-backlog,pair-repair,env-round}.mjs")'` 三个 `main` 均 `function`，32 ms，无副作用；
    3. 传递图**无悬空相对 import、无新增裸依赖**：从 `tide.mjs`+三脚本走完整传递解析 → `files in graph: 41 / unresolved relative imports: none / bare package imports: better-sqlite3, cron-parser`；前者是构建脚本显式 external 的声明依赖，后者已在**今天的** facet 产物图里（同一解析下 facet.js 图 76 files，裸依赖集合含 cron-parser），即既有构建已能解析。`agent-runner/harness/acp.js` 依赖的 `../flotilla/index.mjs` 同样已被 `facet/cli/facet.js:43` 静态引入（本就在产物里）。
  - 产物级判据（grep `"scripts/<name>.mjs"(` 各 ≥1）写进了构建后静态闸 `bundleSelfSufficiencyProblems`（`scripts/build-facet-cli.mjs:96`），由 4.1 在 CI 构建时执行。
- [x] 3.2 三子命令改为 `const mod = await import(...); return mod.main(argv.slice(...))`；删除 exec 分支与 `resolveTideScript` 在 bundle 侧的使用（保留 C 的 fallback 仅作源码树开发便利，或删除——二者选一在实施时按 3.1 结果定，默认保留） — **verify**: bundle 产物不再含 `join(HOME_DIR, "scripts"` 形式的 exec 路径；三子命令在产物上可跑
  - 验证：`scripts/tide.mjs:125-142` `runTideScript` = 先 `TIDE_SCRIPT_LOADERS[name]()`（内联模块）→ `mod.main(argv)`；仅当 **load** 抛 ERR_MODULE_NOT_FOUND 才落到 `resolveTideScript` + exec（默认保留，语义已收窄为「模块装不上」的源码树兜底）。
  - 源码级判据：`scripts/tide.mjs` 已无 `path.join(HOME_DIR, "scripts"` 主路径；单测 `scripts/tide.mjs no longer execs a package-external path as the primary call` 钉死三处 `runTideScript(...)` 都在。
  - 行为差异（有意）：旧 `execFileSync` 在子进程非零退出时抛 `Command failed` 栈；现在退出码**透传**（blocked=1 / 用法=2 / 拒绝=3 / env_gated_pending=4），`facet tide dispatch` 以同一码退出。
  - 产物上跑三子命令：本机无 dist，交 4.1 的 build smoke（CI）。

## 4. A3：构建后冒烟

- [x] 4.1 `scripts/build-facet-cli.mjs`：构建成功后对 `dist/facet.js` 跑三条冒烟（`tide dispatch` 无参退 2 并给用法 / `tide pair-repair` 无参 / `tide env-round` 无参），断言不出现 "Cannot find module" 且输出含子命令特征串；任一失败构建非零 — **verify**: 手动破坏产物（删内联块）后构建红；恢复后绿
  - 验证：`scripts/build-facet-cli.mjs:43`（三条 smoke 定义）、`:72`（`smokeFailure` 判据）、`:96`（`bundleSelfSufficiencyProblems` 静态判据）、`:109`（`assertBundleSelfSufficient`）、构建末尾接线（原 `tide status` 冒烟之后）。
  - **口径修正**（实施事实）：无参 `tide dispatch` 在**进脚本之前**就 return 2（`--changes` 缺失），拿它做冒烟等于没测到本缺陷。三条冒烟因此取**会真正加载内联模块**的 dry/read-only 路径：`dispatch --changes __build_smoke__ --dry-run --no-role`（期望 0 + `card(s) planned`）、`pair-repair __build_smoke__ --dry-run`（期望 2 + `台账里没有`）、`env-round --tails`（期望 0 + `环境门尾巴`）。
  - 可红证明（本机免构建）：`node --test …` 里 `smokeFailure` 三条负例——原始缺陷报错文本（`Cannot find module`）→ `module missing`；错退出码 → `exit 3, expected 0`；缺特征串 → `output missing "card(s) planned"`；静态判据两条负例（`join(HOME_DIR,"scripts"` / 缺任一内联标记）各红。
  - 构建级红绿（删内联块 → 构建红）需 esbuild + 依赖，本机不满足（禁构建）；由 CI 在 `prepack` 上判，接线即本任务交付物。

## 5. 回归与发版

- [x] 5.1 双形态回归测试：① 模拟包内无 scripts（临时 HOME_DIR）断言 fallback 链解析成功；② 断言 bundle 产物中三子命令无 exec 包外路径 — **verify**: 两测试进 `node --test`，各自可独立红
  - 验证：`facet/cli/tide-exec-selfsufficiency.test.mjs`（16 条：15 绿 / 1 skip）。① 四态解析用临时目录（HOME 命中 / env 覆盖 / REPO 命中 / 全失列全路径）；② 静态产物形态 + 真实 `dist/facet.js` 存在时的产物断言（本机 skip，CI 构建后跑）。
  - 独立可红：实施中两次真实抓到红——env 覆盖态最初 fixture 放错目录（红→改 fixture 绿）、`HOME_DIR` 负例最初字符串不含独立 `"scripts"`（红→改 fixture 绿），证明两条判据不是恒绿。
  - `node --test facet/cli/tide-exec-selfsufficiency.test.mjs` → `# tests 16 / pass 15 / fail 0 / skipped 1`。
- [x] 5.2 facet 版本 bump；全局安装实测 `tide dispatch --changes x --repo r --cwd w --dry-run` 走通（或按预期报缺参后到 main） — **verify**: 安装日志 + 命令输出进 notes
  - 验证：`facet/cli/package.json` `0.5.4 → 0.5.5`。
  - 全局安装实测**本机不可做**（需 `npm pack` → 构建；本机无 node_modules/esbuild 且 8GB 禁构建，publish 属发版动作）。替代证据按 change 自己的 Workflow follow-up 口径：CI 的 `prepack` 构建 + 4.1 三条产物冒烟 = 全局安装后同一条代码路径；安装日志留待发版流水线。记录在 `notes/implementation.md`。
- [x] 5.3 `openspec validate fix-facet-cli-tide-exec-scripts --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 facet-cli-tide-script-selfsufficiency
  - 验证：`openspec validate fix-facet-cli-tide-exec-scripts --strict` → `Change 'fix-facet-cli-tide-exec-scripts' is valid`，`RC=0`。
  - **归档不在实施岗做**：worker 分支归档会把 change 目录从分支上抹掉，合并即丢账。归档 + `openspec/specs/` sync 留给主理人（合并后按 skill §4 备份再归档）。

## Workflow follow-up

- A2 的「保留或删除 C 的 fallback」按 3.1 实测结果定；默认保留作开发便利（语义已收窄为源码树兜底）。→ 已按默认保留，且仅作 load 失败兜底。
- 与 c1 的 run-backlog 同文件并存：先合一方再动另一方，或明确段落边界后并行（D3）。→ 边界见 2.3；c1 未实施，本树零冲突。
- 全局安装验证需要本地 build（8GB 机器约束在讨论中——如无法本地跑，产物冒烟以 CI 的 image 构 build 为准，notes 记录替代证据）。→ 按此执行，见 5.2。
