# Design

## Context

见 proposal.md — Why。事实基线（全部实测于 facet@0.5.4 全局装）：

- bundle 三处 exec：`dist/facet.js` :26181（`tide-run-backlog.mjs`）、:26231（`tide-pair-repair.mjs`）、:26243（`tide-env-round.mjs`），路径均为 `path.join(HOME_DIR, "scripts", …)`；`HOME_DIR = path.resolve(dirname(import.meta.url), "..")`（:26254）= `facet/cli/`。
- `facet/cli/scripts/` 在 git 树与安装产物中都不存在；`scripts/build-facet-cli.mjs` 的拷贝清单（:100-190 区域）不含 `scripts/`。
- 打捆状态不一致：`tide-env-round.mjs` 已是内联模块（`async "scripts/tide-env-round.mjs"()` :25643），`tide-run-backlog.mjs` / `tide-pair-repair.mjs` 未内联（grep `async "scripts/tide-…"` 计数 0）。
- esbuild 配置（build-facet-cli :95-125）：单入口 `facet/cli/facet.js`、`--bundle --format=esm --target=node20`、`--external:better-sqlite3`、`--external:acpx`；`facet.js` 在 :6889 动态导入 `../../scripts/tide.mjs`——所以 tide.mjs 及其静态 import 图会进 bundle，但 tide.mjs 对三脚本只用 exec 路径字符串、没有 import，故三者不入图。
- 三个脚本自身 import `../lib/*`、`../server/*`（如 wave-ledger、tide-task-card）——若走「拷文件」方案要完整依赖闭包，正是 build-facet-tide.mjs 的 CLOSURE 手工清单那种易漏形态（本仓已有一例：pair-repair 漏在发布包外）。
- 并行面：finddata-c1 的 `tide-task-plan-and-role-stages` 改 `tide-run-backlog` **内部逻辑**（台账 kind/needs 两列）；本 change 只对其加 `main(argv)` 导出薄壳。两者段落不重叠但同文件——实施时先合一方再动另一方，或明确段落边界。

## Goals / Non-Goals

**Goals:**
- 全局包三子命令自足（不再 exec 包外文件）
- 源码树场景经 fallback 链立即可用（C 一次性兜底）
- main(argv) 导出使 bundle 内联可直调
- 构建后冒烟覆盖三子命令
- 回归测试钉住「不依赖包外文件」

**Non-Goals:**
- 不重写三脚本 CLI 解析（保持 argv 语义）
- 不改 run-backlog 调度逻辑（c1 的 change 管它的内容面）
- 不做 npm 包拆分
- 不拷 scripts 文件进包（B 方案被 A 取代——依赖闭包不可维护）

## Decisions

### D1 正式方案选 A（bundle 内联+main(argv)）而非 B（拷文件）

**选择**：三脚本抽 `main(argv)`；`scripts/tide.mjs` 对三脚本改为 `await import("../../scripts/<name>.mjs")`（esbuild 会把它们打进 bundle）；bundle 内 tide 子命令调 `main(argv)`，不 exec。

**理由**：全局包自足是唯一正确终态；B 的依赖闭包就是 build-facet-tide 手工 CLOSURE 的已知失败形态（漏一个文件发布即断）；C（仅 fallback）只解源码树场景，装到用户机器仍坏。esbuild 已验证能内联 `tide-env-round.mjs`（先例在），说明三个脚本的依赖都可入图。

**备选**：B 拷文件——被否（闭包维护成本 + 已有一例失败史）。

### D2 C 作为第一组任务先落地

**选择**：fallback 链（HOME_DIR → REPO/scripts → TIDE_SCRIPTS_DIR → 报全路径）先做，一行级。

**理由**：今晚多个会话在源码树里跑全局 CLI，A 的完整实施需要时间；C 先解燃眉且不与 A 冲突（A 落地后 C 的分支自然只剩「REPO 命中」的兜底语义，可留作开发便利）。

### D3 main(argv) 抽取的边界

**选择**：只抽入口壳——`export function main(argv)` 包住现有 main 的全部逻辑，argv 从参数来；原 `if (isMain(import.meta.url)) main(process.argv.slice(2))` 保留。**不重构内部函数**（c1 正在改 run-backlog 内部，避免冲突）。

**理由**：最小侵入；两组 change 在同一文件上只在「文件头部导出区」与「其内部逻辑」两个不相交段落。

### D4 构建后冒烟

**选择**：`build-facet-cli.mjs` 构建后跑 `dist/facet.js tide dispatch --help` 风格的三条冒烟（dry 路径不触网），断言输出含子命令特征串且不出现 "Cannot find module"。

**理由**：与 e9 的「bundle 必须能跑 facet tide status」冒烟同款；本缺陷之所以从发布起就坏，正是因为构建没有冒烟这条路径。

### D5 回归测试的双形态

**选择**：测试在「模拟包内无 scripts」环境（临时目录作 HOME_DIR）下：① 断言 fallback 链解析到 REPO/scripts（C 的语义）；② 断言 bundle 产物中三子命令不 exec 包外路径（A 的语义，以产物文本/实际调用断言）。

**理由**：C 与 A 各有一条可红的判据；只测其一会让另一形态回归无感。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| A 内联三脚本使 bundle 变大 | 三脚本合计 ~63KB 源，入图后增量可控（tide-env-round 已内联为证） |
| `process.argv` 副作用在多入口下互扰 | D3 只抽 argv 参数；bundle 内调 main(argv) 不写全局 argv |
| 与 c1 的 run-backlog 改动冲突 | 段落边界（导出区 vs 内部逻辑）+ 先合一方再动另一方 |
| fallback 链掩盖 A 未完成 | D5 双形态测试 + 构建冒烟；A 的完成判据是「产物中无 exec 包外路径」 |
| 构建冒烟的 dry 路径可能触网/耗时 | 冒烟只用帮助/参数校验路径（不带 --repo 的真实派发） |

## Migration Plan

1. （C）`scripts/tide.mjs` fallback 链 + 单测四态；立即可用。
2. （A1）三脚本各加 `main(argv)` 导出薄壳 + 回归（薄壳行为不变）。
3. （A2）tide.mjs 三子命令改 `await import` + 调 main；删 exec 分支。
4. （A3）build-facet-cli.mjs 构建后冒烟三条。
5. （D5）双形态回归测试。
6. facet 版本 bump + 全局安装实测。
7. 归档。

## Open Questions

- esbuild 对三脚本的动态 import（`await import("../../scripts/x.mjs")`）是否全部入图（tide-env-round 已是先例，另两个需实测确认无外部依赖阻断）——实施 A2 第一步先验证。
