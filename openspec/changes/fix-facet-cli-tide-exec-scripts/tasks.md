# Tasks

## 1. C：fallback 链（过渡，先落地）

- [ ] 1.1 `scripts/tide.mjs`：抽 `resolveTideScript(name)` 纯函数，按序解析 `HOME_DIR/scripts/<name>` → `path.resolve(REPO, "scripts", name)` → `process.env.TIDE_SCRIPTS_DIR` 下同名；全失抛错并列出三条绝对路径（MUST NOT 裸 Cannot find module） — **verify**: 单测四态——HOME 命中 / REPO 命中 / env 覆盖优先 / 全失报全路径
- [ ] 1.2 三处 exec 调用点（dispatch/pair-repair/env-round）改用 `resolveTideScript` — **verify**: 在源码树中跑全局 CLI `tide env-round --help` 不再报 Cannot find module（或按预期报缺参）

## 2. A1：main(argv) 导出薄壳

- [ ] 2.1 `scripts/tide-run-backlog.mjs` 抽 `export function main(argv)`：现有入口逻辑包进该函数、argv 从参数来；`isMain` 薄壳保留转调 `main(process.argv.slice(2))` — **verify**: 直接运行 `node scripts/tide-run-backlog.mjs --changes x --dry-run` 行为与变更前一致；`main([...])` 直调同形
- [ ] 2.2 同 2.1 处理 `tide-pair-repair.mjs` 与 `tide-env-round.mjs` — **verify**: 两脚本直跑与直调各一次对拍
- [ ] 2.3 与 c1 的 `tide-task-plan-and-role-stages` 段落边界确认：本任务只动文件头部导出区与其下方薄壳，不改内部逻辑段 — **verify**: `git diff` 中改动行全在导出区附近；与 c1 分支合并时零冲突（或仅 import 区冲突）

## 3. A2：bundle 内联与 exec 移除

- [ ] 3.1 先验证：`scripts/tide.mjs` 对三脚本改 `await import("../../scripts/<name>.mjs")` 后 esbuild 是否全部入图（tide-env-round 已入图为先例；另两个实测） — **verify**: 构建产物 grep 三个 `async "scripts/<name>.mjs"()` 模块各 ≥1
- [ ] 3.2 三子命令改为 `const mod = await import(...); return mod.main(argv.slice(...))`；删除 exec 分支与 `resolveTideScript` 在 bundle 侧的使用（保留 C 的 fallback 仅作源码树开发便利，或删除——二者选一在实施时按 3.1 结果定，默认保留） — **verify**: bundle 产物不再含 `join(HOME_DIR, "scripts"` 形式的 exec 路径；三子命令在产物上可跑

## 4. A3：构建后冒烟

- [ ] 4.1 `scripts/build-facet-cli.mjs`：构建成功后对 `dist/facet.js` 跑三条冒烟（`tide dispatch` 无参退 2 并给用法 / `tide pair-repair` 无参 / `tide env-round` 无参），断言不出现 "Cannot find module" 且输出含子命令特征串；任一失败构建非零 — **verify**: 手动破坏产物（删内联块）后构建红；恢复后绿

## 5. 回归与发版

- [ ] 5.1 双形态回归测试：① 模拟包内无 scripts（临时 HOME_DIR）断言 fallback 链解析成功；② 断言 bundle 产物中三子命令无 exec 包外路径 — **verify**: 两测试进 `node --test`，各自可独立红
- [ ] 5.2 facet 版本 bump；全局安装实测 `tide dispatch --changes x --repo r --cwd w --dry-run` 走通（或按预期报缺参后到 main） — **verify**: 安装日志 + 命令输出进 notes
- [ ] 5.3 `openspec validate fix-facet-cli-tide-exec-scripts --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 facet-cli-tide-script-selfsufficiency

## Workflow follow-up

- A2 的「保留或删除 C 的 fallback」按 3.1 实测结果定；默认保留作开发便利（语义已收窄为源码树兜底）。
- 与 c1 的 run-backlog 同文件并存：先合一方再动另一方，或明确段落边界后并行（D3）。
- 全局安装验证需要本地 build（8GB 机器约束在讨论中——如无法本地跑，产物冒烟以 CI 的 image 构 build 为准，notes 记录替代证据）。
