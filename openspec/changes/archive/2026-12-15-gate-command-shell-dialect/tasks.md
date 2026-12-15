# 任务：gate-command-shell-dialect

- [x] 1.1 判据命令执行环境与方言校验（取用解析结果前拒绝被 YAML 吞掉 `!` 的值 / 方言用 pin 测钉住） — **verify**: 两态单测

  > **验证（2026-12-12 第四轮，本机 macOS / node v26.13.0，js-yaml 4.3.2）：**
  > - 实现改为**向解析器取证**：`findUnquotedBangCommand` 用 js-yaml `listener` 观察节点 tag，裸 `!`（非特定 tag）即命中，不再枚举文本拼写。
  > - `node --test server/gate-command-shell-dialect.test.js` → `tests 6 / pass 6 / fail 0`：refused 表 12 种拼写（同行 / 换行 / flow / dash+换行 / compact dash / 引号键 / 冒号空格 / `&anchor` 同行·分行·隔注释 / 显式键 `? command` / 跨行 plain）全部具名拒绝且行号指向 `!` 行；legal 表 11 类容器（单双引号、跨行引号、`|`、`>`、注释、flow 引号值、`!!str`、值中 `!`、`!=`）不触发且原值完整；case 10 引号版两态 pass→fail（真文件、真评测器）；case 11 `sh -c '! …'` rc=0 方言 pin；case 12 第二车道。
  > - 红绿对照：先落测试，旧正则 finder 红在 `legal containers … comment that shows the flow shape`（误报）与 refused 表（缺 anchor / 显式键）；换 listener 实现后 6/6 绿。
  > - 审核 M1 三例（注释 flow / 块标量 flow / 跨行引号）→ `finder:null`、正常加载；S1 三例（anchor / anchorSplit / explicitKey）→ 全部 `acceptance_bang_unquoted` 拒绝；N1（`target: ! …`）→ 拒绝且文案为「value」。
  > - 回归（受影响的单文件）：`server/tide-task-plan.test.js` 50/50、`server/tide-gate-ci-not-applicable.test.js` 17/17、`lib/wave-ledger.test.js` 19/19、`lib/story-evidence-decl.test.js` 8/8。
  > - 真实数据：全仓 1137 个 `*.yaml` 命中 0；40 个真实 `tasks.yaml` 39 ok / 1 refused（`ledger-repo-repoint` 的 `yaml_invalid` 27:30，基线 HEAD 版本同红）；7 个真实 `acceptance.yaml` 全 ok。
  > - 探针：`node tmp/verifier-m1-probe.mjs` → 四种拼写 `accepted:false acceptance_bang_unquoted`（line 7/8/5/6）；quoted `target:"! grep -q residue f.txt"`；pack 同形 `no-prototype-builtin → pass`。
  > - **复验（2026-12-12 本回合，node v26.13.0 / js-yaml 4.3.2）**：dialect 6/6；回归 50/50、17/17、19/19、8/8（逐文件单跑）；全仓 1156 个 `*.yaml` finder 命中 0；41 个 `tasks.yaml`（含归档/模板）中唯一非 changeId 类失败是基线 `ledger-repo-repoint` 的 `yaml_invalid`（27:30），`acceptance_bang_unquoted` 命中 0；7 个真实 `acceptance.yaml` 经 `readAcceptanceDecl` 全 ok。
  > - **环境**：本仓 `engines: node >= 22`。PATH 默认 node v20.20.2 跑本文件是 `SIGSEGV`（非断言失败、别误判产品缺陷），须 `/opt/homebrew/opt/node@26/bin/node`。
  >
  > **落点**：`server/tide-task-plan.js::findUnquotedBangCommand` + `bangPosition`（解析期节点 tag → 证据行）；`loadTaskPlan` 取用前抛 `TaskPlanError(acceptance_bang_unquoted)`；`lib/story-evidence-decl.js::readAcceptanceDecl` 同守卫；`server/gate-command-shell-dialect.test.js`；`tmp/verifier-m1-probe.mjs`。
  > `facet/acceptance/acceptance.js` 按 D2 **未改**（`!` 是 POSIX，`sh -c` 正确，缺陷在 YAML 层）。
  >
  > **根因**：不是 `sh -c` 不认 `!`（实测 `rc=0`，评测器判 pass），是 **js-yaml 把行首 `!` 当 tag 吞掉**，判据因此反转。见 `design.md` D1。
  >
  > **为什么放弃枚举拼写**：前几轮用正则逐轮补拼写（同行 → 换行 / flow → compact dash / 引号键 / 冒号空格），每次审核都能再找到漏拦（本轮 anchor / 显式键）或误报（注释 / 块标量 / 跨行引号）。枚举的判据是「我想到的写法」，而缺陷的定义是「解析器吞了 `!`」——两者永远对不齐。改为直接问解析器后，refused 与 legal 两张表由同一个事实源保证，且 refused 表同时充当 pin：若未来 js-yaml 不再发 `listener` 事件，测试先红。

- [x] 1.2 `acceptance.yaml` 车道接同一守卫（2026-12-12 审核 S3：同机制的第二条真实车道） — **verify**: 该车道两态单测

  > **验证（2026-12-12，本机 macOS / node v26.13.0）：**
  > - `node --test server/gate-command-shell-dialect.test.js` case 12 → 同行 / 换行两种拼写 `readAcceptanceDecl().ok === false`、`errors[0].code === "acceptance_bang_unquoted"`（消息带 `第 N 行`）；引号版 `ok === true`、`scenarios[0].target === "! grep -q residue f.txt"`（`!` 保留）。
  > - 探针：`node tmp/verifier-m1-probe.mjs` → `acceptance.yaml same-line {"ok":false,"first":"acceptance_bang_unquoted"}` / `next-line` 同 / `quoted {"ok":true,"target":"! grep -q residue f.txt"}`。
  > - 回归：`lib/story-evidence-decl.test.js` 8/8 绿（既有行为不变）；7 个真实 `acceptance.yaml` 全 ok。
  >
  > **落点**：`lib/story-evidence-decl.js` —— `readAcceptanceDecl` 调用 `findUnquotedBangCommand`（`../server/tide-task-plan.js`；lib → server import 在本仓有既有先例，见 `design.md` D5），命中返回既有错误形状 `{ok:false, errors:[{code:"acceptance_bang_unquoted", path, message}]}`。一个守卫、两条车道，不复制逻辑。

> **复验（2026-12-13 本回合，macOS / node v26.13.0 / js-yaml 4.3.2；命令一律 `/opt/homebrew/opt/node@26/bin/node`）：**
> - 绿：`node --test server/gate-command-shell-dialect.test.js` → `tests 6 / pass 6 / fail 0`；回归逐文件 `server/tide-task-plan.test.js` 50/50、`server/tide-gate-ci-not-applicable.test.js` 17/17、`lib/wave-ledger.test.js` 19/19、`lib/story-evidence-decl.test.js` 8/8。
> - 红：基线树独立 worktree（`7b0c9737`）+ 本测试文件 → `SyntaxError: … does not provide an export named 'findUnquotedBangCommand'`，`tests 1 / pass 0 / fail 1`；临时 worktree 已 `git worktree remove`。
> - 审核 M1/S1/N1 独立复跑（`node tmp/probe-bang.mjs`）：M1 三例（注释内 flow / 块标量内 flow / 跨行双引号）→ `finder:null load:ok`；S1 三例（`&a !` 同行 / 分行 / 显式键 `? command`）→ `REJECTED acceptance_bang_unquoted` line 9/10/10；N1（`target: ! …`）→ 拒绝且文案为 `target: ! … — quote the whole value`。
> - 真实数据负向对照：全仓（含 `repos/`，排除 `.git`/`node_modules`）`*.yaml` **1156 个，finder 命中 0**；41 个真实 `tasks.yaml` 40 加载 / 1 拒绝（`ledger-repo-repoint` 基线同红 `yaml_invalid`）；7 个真实 `acceptance.yaml` 0 拒绝；`sh -c '! …'` rc=0。
> - `openspec validate gate-command-shell-dialect --strict` → `Change 'gate-command-shell-dialect' is valid`（`skip_specs`）。
