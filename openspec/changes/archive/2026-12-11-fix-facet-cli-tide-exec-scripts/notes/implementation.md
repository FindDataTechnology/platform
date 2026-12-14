# 实施记录 — fix-facet-cli-tide-exec-scripts

- 分支：`tide/cli-exec`
- 基线：`f0e4d93f120a1e68c8690452d096cfdd16d3122d`
- 日期：2026-12-11
- 环境事实：该 worktree **无 node_modules**；`better-sqlite3` 不可用（跨 checkout 的 prebuild ABI 不匹配，软链后 `node -e "require('better-sqlite3')"` 实测 **Segmentation fault**，软链已撤）；本机 8GB **禁构建**。凡需台账或打包产物的验证，下列均给出「本机真跑到的」与「交 CI 的」两段，不混写。

## 1. 改了什么

| 文件 | 改动 |
|---|---|
| `scripts/tide.mjs` | `resolveTideScript`（HOME→TIDE_SCRIPTS_DIR→REPO，全失列全路径）、`runTideScript`（先内联模块 `main(argv)`，load 失败才落文件兜底）、`buildDispatchArgv` / `buildPairRepairArgv` 纯函数；三处 exec 调用点改走 `runTideScript`（:727/:813/:818） |
| `scripts/tide-run-backlog.mjs` | 全流程收进 `export async function main(argv)`（:75）；`arg`/`has` 读入参；9 处 `process.exit(n)` → `return n`；文件尾 `isMain` 薄壳（含文件名闸，防 bundle 内自跑） |
| `scripts/tide-pair-repair.mjs` | `main` 导出（:332）；`isMain` 改 `isEntrypoint` + 文件名闸（:596-597） |
| `scripts/tide-env-round.mjs` | 同上（:507 / :812-813）；`mainEnvRound` 别名保留 |
| `scripts/build-facet-cli.mjs` | `TIDE_EXEC_SMOKES`（:43）、`smokeFailure`（:72）、`bundleSelfSufficiencyProblems`（:96）、`assertBundleSelfSufficient`（:109）；构建末尾接静态闸 + 三条产物冒烟；`buildCli()` 入口守卫使其可被单测 import |
| `facet/cli/tide-exec-selfsufficiency.test.mjs` | 新增回归（16 条） |
| `facet/cli/package.json` | 0.5.4 → 0.5.5 |
| `openspec/changes/fix-facet-cli-tide-exec-scripts/tasks.md` | 逐条勾选 + 验证记录 |

## 2. 本机真跑到的证据

**① 三模块导出且 import 无副作用**

```
$ node -e 'const m=await import("./scripts/tide-run-backlog.mjs"); const p=await import("./scripts/tide-pair-repair.mjs"); const e=await import("./scripts/tide-env-round.mjs"); console.log(typeof m.main, typeof p.main, typeof e.main, typeof e.mainEnvRound)'
function function function function
```

`facet/cli/tide-exec-selfsufficiency.test.mjs` 用例 7 进一步断言 import 后 **TIDE_DB 文件不存在**（import 不得建波）。

**② 旧路径必炸、新路径能跑（同一命令）**

```
$ node -e 'const {runTideScript}=await import("./scripts/tide.mjs"); console.log("code:", await runTideScript("tide-env-round.mjs",["--help"]))'
用法: tide env-round <taskId> [options]
…
code: 0
```

旧实现 exec `<pkg>/facet/cli/scripts/tide-env-round.mjs`（该目录在 git 树与安装产物中都不存在）→ 必然是 `Cannot find module`。

**③ CLI 薄壳 vs main(argv) 对拍**

```
$ node scripts/tide-run-backlog.mjs ; echo EXIT=$?
tide-run-backlog: --changes is required (comma-separated change ids)
EXIT=2

$ node -e 'const {main}=await import("./scripts/tide-run-backlog.mjs"); const c=await main([]); console.log("returned:",c); process.exit(c)'
tide-run-backlog: --changes is required (comma-separated change ids)
returned: 2   → EXIT=2
```

pair-repair / env-round 的 `--help` 直跑与直调输出前三行 `diff` 相同（`PAIR_SAME` / `ENV_SAME`）。

**④ 新增回归**

```
$ node --test facet/cli/tide-exec-selfsufficiency.test.mjs
ok 1..15 (resolveTideScript 四态 / argv builders / import 安全 / in-process run / 兜底 exec / smokeFailure 三条负例 / bundle 静态判据两条负例)
ok 16 … # SKIP (facet/cli/dist/facet.js 不存在——本机未构建)
# tests 16  # pass 15  # fail 0  # skipped 1
```

两条判据**不是恒绿**：实施中出现过两次真红（env 覆盖态的 fixture 目录放错；HOME_DIR 负例的字符串不含独立 `"scripts"`），修 fixture 后转绿。

**⑤ 入图前置条件（免构建的静态证据，替代「先构建一次」）**

对 `tide.mjs` + 三个 worker 脚本做传递 import 解析（相对 specifier 必须落到真文件；裸包名单独记）：

```
files in graph: 41
unresolved relative imports: none
bare package imports: better-sqlite3, cron-parser
```

- `better-sqlite3` 是构建脚本 **显式 external** 的声明依赖；`cron-parser` 已在**今天的** facet 产物图里（从 `facet/cli/facet.js` 走同样解析：graph 76 files，裸依赖 = `@deepseek-ai/dsh-sdk-client / @finddatatechnology/run-card / better-sqlite3 / cron-parser / js-yaml`），即既有构建已能解析它。
- 结论：本 change 新增的 41 文件图**没有新增任何裸依赖、没有悬空相对 import**；CI 构建失败的唯一剩余风险是 esbuild 自身语法面（低）。

**⑥ 受影响单文件测试（含基线对拍）**

| 文件 | 本树 | 基线 `f0e4d93f`（`git archive` 到 /tmp） |
|---|---|---|
| `scripts/tide-env-round.test.mjs` | 21 pass / 0 fail | — |
| `test/tide-pair-repair.test.mjs` | 22 pass / 0 fail | — |
| `scripts/tide.test.mjs` | 19 pass / **4 fail** | 19 pass / **4 fail（同 4 条）** |

4 条红的成因在两侧逐字相同：`ERR_MODULE_NOT_FOUND: Cannot find package 'better-sqlite3' imported from …/lib/wave-ledger.js` —— 本 worktree 无 node_modules，**非本 change 引入**。tide.test.mjs 里不碰台账的 19 条（纯渲染函数 + skill sync 闸）两侧都绿。

**⑦ openspec**

```
$ openspec validate fix-facet-cli-tide-exec-scripts --strict
Change 'fix-facet-cli-tide-exec-scripts' is valid      RC=0
```

## 3. 交 CI 判的（本机做不了，接线已完成）

1. **构建产物内联**：`prepack` 会跑 `scripts/build-facet-cli.mjs`；构建末尾先跑静态闸（三处 `"scripts/<name>.mjs"(` 必须在产物里、且不得出现 `path.join(HOME_DIR, "scripts"`），再在产物上真跑三条冒烟（dispatch dry-run / pair-repair dry-run / env-round --tails）。任一红 → 构建非零。
   - 为什么不是「无参 dispatch 退 2」：无参在进脚本**之前**就返回 2，测不到本次缺陷；dry 路径才会真正加载内联模块。
2. **全局安装实测**：`npm pack` 后干净环境 `facet tide dispatch --changes x --repo r --cwd w --dry-run`。本机无法构建，替代证据 = 上一条构建冒烟（同一条代码路径）。安装日志留发版流水线。
3. **biome lint**：本机无 biome（无 node_modules），未跑；改动仅新增导出/闭包读参与注释，未动格式。

## 4. 口径裁定（报调度岗）

- **spec 文内顺序冲突**：requirement 正文写 `HOME → REPO → env`，同 requirement 的 Scenario「显式覆盖命中」与 task 1.1 判据却要求 **env 优先于 REPO**。实现按 Scenario：`HOME → TIDE_SCRIPTS_DIR → REPO`。若主理人认为应以正文为准，改 `resolveTideScript` 两行顺序 + 对应单测即可。
- **归档**：implementer 分支不归档（归档会把 change 目录从分支抹掉）；留给主理人合并后做。
