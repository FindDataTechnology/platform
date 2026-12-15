# 审核记录 · gate-command-shell-dialect（第三轮复核）

- 审核岗：tide-reviewer（只出结论，不改代码）
- 卡片：`bl-gate-command-shell-dialect--review`（wave `backlog-1797076223472-nefgou`）
- 本树：`drive/gate-command-s` @ `3f24850a3d1c1e4c443326714de6efb19d60e9aa`（基线 = HEAD，本分支 0 提交；实现全在工作树）
- 环境：macOS / node v26.13.0
- 时间：2026-12-12

verdict: block

上一轮的 M1（换行 / flow 拼写漏拦）与 M2（proposal 与代码相反、任务未勾选）在**工作树**里已修复：
proposal 已改写成「YAML tag 吞 `!`」的真根因，tasks.md 的 1.1/1.2 已勾选并附验证记录，守卫补到五种拼写。
14/14 测试真绿、4 套回归真绿、全仓负向对照命中 0、strict valid。

本轮打回的不是这些：守卫在**自己声明的负例边界**上仍有可复现的假阳性（合法 tasks.yaml 被具名拒绝），
且同一静默反转机制在 `&anchor` 前缀 / 显式键两种拼写下仍会被 `loadTaskPlan` 接受。打回理由逐条带
文件:行号与复跑命令，见下。

## 一、逐条对拍（change 无 spec delta，`skip_specs: true`；契约 = proposal 判据 + tasks.md）

| # | 判据 | 实测 | 结论 |
|---|---|---|---|
| 1 | 未引号 `!` 前缀的同行拼写 → `TaskPlanError`，`errors[0].code = acceptance_bang_unquoted`，行号指向 `!` 所在行 | case 6 真绿；`node tmp/verifier-m1-probe.mjs` → `tasks.yaml same-line {"accepted":false,...,"message":"tasks.yaml line 7: ..."}` | 通过 |
| 2 | 五种自然拼写（同行 / 换行 / flow / dash+换行 / compact dash，含引号键与冒号前空格）全部具名拒绝 | case 7/8/9/13/14 真绿；探针四种拼写全部 `accepted:false`、`acceptance_bang_unquoted`（line 7/8/5/6） | 通过 |
| 3 | 引号版 `command: "! grep -q …"` 正常加载，同一条命令在无残留 / 有残留文件上判 pass / fail | case 10 走真实 `evaluateAcceptance`（`facet/acceptance/acceptance.js:189` 的 `execFileSync("sh", ["-c", target])`）：clean→`pass`，dirty→`fail` | 通过 |
| 4 | 与 pack-dashboard-lint-fix 卡同形命令（真 plan + 真评测器）→ 正常判 pass | 探针 `pack-form no-prototype-builtin [{"id":"no-prototype-builtin","outcome":"pass"}]` | 通过 |
| 5 | `sh -c '! …'` → rc=0（方言 pin） | case 11 真绿 | 通过 |
| 6 | `acceptance.yaml` 第二车道同形拒绝；引号版保留 `!` | case 12 真绿；探针 `same-line/next-line → acceptance_bang_unquoted`，`quoted → target:"! grep -q residue f.txt"`；另用 CJS `require('./lib/story-evidence-decl.js')`（tide-regate 的真实通道）复验：`false acceptance_bang_unquoted` | 通过 |
| 7 | `openspec validate --strict` | `Change 'gate-command-shell-dialect' is valid`（skip_specs） | 通过 |

**负向对照（真实数据）**：全仓 1156 个 `*.yaml` 过守卫命中 0；41 个真实 `tasks.yaml` 走
`loadTaskPlanFile`：40 个正常加载，唯一拒绝 `ledger-repo-repoint/tasks.yaml` 是基线同红的
`yaml_invalid: bad indentation (27:30)`（baseline 版本复跑同红）；7 个真实 `acceptance.yaml` 全部
`ok`（0 被拒）。上线当天不误伤在途 plan——这一条成立。

## 二、must-fix M1：守卫对自己承诺的负例边界假阳性（合法 plan 被具名拒绝）

`proposal.md:35-36` 明文承诺：「负例边界：`!=`、`!!str`、块标量 `|` / `>` 的正文、注释行、引号值
——**均不触发**（case 5）」；`design.md:90` 风险处置也写「注释行不匹配；块标量正文不扫」。
case 5 只覆盖了「整行注释里写同行形状」与「`command: |` 正文以 `!` 开头」两种，**没有覆盖 flow
形状出现在这些容器里的情况**。实测三种容器全部误报：

### 1. 注释行里的 flow 形状

```bash
node --input-type=module -e "
import { findUnquotedBangCommand, loadTaskPlan } from './server/tide-task-plan.js';
const t = ['tasks:','  - id: \"1.1\"','    kind: implement','    acceptance:',
'      - id: x','        kind: command-succeeds','        command: grep -q x f',
'        # example of the bug: {id: y, command: ! grep -q residue f}',''].join('\n');
console.log('finder:', JSON.stringify(findUnquotedBangCommand(t)));
try { loadTaskPlan(t); console.log('ACCEPTED'); } catch (e) { console.log('REJECTED', e.errors[0].code); }"
```

实测输出：

```
finder: {"line":8,"source":"# example of the bug: {id: y, command: ! grep -q residue f}","spelling":"flow"}
REJECTED acceptance_bang_unquoted
```

- 位置：`server/tide-task-plan.js:184`（FLOW 正则）与 `server/tide-task-plan.js:194-196`（逐行
  `matchAll`，不跳过整行注释）。`outsideQuotes` 只做引号奇偶校验，不识别「这一行本身是注释」。
- 后果：作者在 tasks.yaml 里写一行**注释**（例如记录这个坑的示例），`loadTaskPlan` 直接抛
  `TaskPlanError`，`scripts/tide-run-backlog.mjs:1745-1749` 捕获后 `exit 2`，整轮不派发任何任务；
  错误消息指向注释行。合法输入 → 派发被整轮拒绝，且与本 change 自己写下的契约相反。
- 最小修法：FLOW 匹配前加一条 `if (/^\s*#/.test(line)) continue;`（case 5 补一条 flow-in-comment 负例）。

### 2. 块标量正文里的 flow 形状

```bash
node --input-type=module -e "
import { findUnquotedBangCommand, loadTaskPlan } from './server/tide-task-plan.js';
const t = ['tasks:','  - id: \"1.1\"','    kind: implement','    acceptance:',
'      - id: x','        kind: command-succeeds','        command: |','          {a, command: ! grep -q x f}',''].join('\n');
console.log('finder:', JSON.stringify(findUnquotedBangCommand(t)));
try { loadTaskPlan(t); console.log('ACCEPTED'); } catch (e) { console.log('REJECTED', e.errors[0].code); }"
```

实测输出：`finder: {"line":8,...,"spelling":"flow"}` / `REJECTED acceptance_bang_unquoted`。
`design.md:62-64`（D1b）说块标量正文不扫——这只对形状 3（键独占行）成立，FLOW 仍扫正文。

### 3. 跨行双引号标量的续行

```
        command: "echo foo
        command: ! grep -q x f"
```

实测：YAML 解析为 `echo foo command: ! grep -q x f`（引号内的合法数据），finder 仍在第 7 行报
`same-line` 并拒绝。属于 proposal 承诺的「引号值不触发」边界。

**为什么算必须修**：这不是「残余误报风险」级别的备注，而是实现与自己写下的负例契约相反，
且有确定性复现（合法 plan → 具名拒绝 → 整轮不派发）。真实语料当前 0 命中只说明频率低，
不改变契约不成立的事实；case 5 声称「钉住负例」但漏了这三种容器。

## 三、should-fix S1：anchor 前缀 / 显式键仍静默反转（同 bug 类）

```bash
node --input-type=module -e "
import { findUnquotedBangCommand, loadTaskPlan } from './server/tide-task-plan.js';
const mk = (e) => ['tasks:','  - id: \"1.1\"','    kind: implement','    acceptance:', ...e, ''].join('\n');
for (const [name, e] of Object.entries({
  anchor: ['      - id: x','        kind: command-succeeds','        command: &a ! grep -q \'residue\' f.txt'],
  anchorSplit: ['      - id: x','        kind: command-succeeds','        command: &a','          ! grep -q \'residue\' f.txt'],
  explicitKey: ['      - id: x','        kind: command-succeeds','        ? command','        : ! grep -q \'residue\' f.txt'],
})) {
  const t = mk(e);
  console.log(name, 'finder:', JSON.stringify(findUnquotedBangCommand(t)));
  try { console.log(name, 'ACCEPTED target=', JSON.stringify(loadTaskPlan(t).tasks[0].acceptance[0].target)); }
  catch (err) { console.log(name, 'REJECTED', err.errors?.[0]?.code); }
}"
```

实测输出（三种全部接受，`!` 已消失）：

```
anchor       finder: null / ACCEPTED target= "grep -q 'residue' f.txt"
anchorSplit  finder: null / ACCEPTED target= "grep -q 'residue' f.txt"
explicitKey  finder: null / ACCEPTED target= "grep -q 'residue' f.txt"
```

- 位置：`server/tide-task-plan.js:183`（SAME_LINE 只允许 `- ` 前缀，不允许 `&anchor`）与
  `server/tide-task-plan.js:182-185`（KEY 不覆盖显式键 `? command` / `: ! …`）。
- 判断：`design.md` Non-Goals 写「守卫只认 command/target 键 + 裸 `!`」，anchor 前缀确实不是「裸 `!`」，
  可解释为设计外残余；但结果是**静默反转**——恰好是本 change 要消灭的那类后果。若保留为已知边界，
  请在 design Non-Goals / Risks 点名这两种拼写（现在没写）；否则补守卫。
  anchor 复用命令是 YAML 的正常用法（同一命令挂两个 acceptance 条目），不建议只靠「没人这么写」。

## 四、nice-to-have N1：`target` 键的错误文案说「command」

`server/tide-task-plan.js:478` 的错误文案统一写 `a criterion command starts with...`，
但守卫同时匹配 `target:`。`file-contains` 卡的 target 是路径，若路径以 `!` 开头会被拒，
文案却让作者去引号化「command」。不影响判定方向，下一轮顺手把文案改成「command/target」即可。

## 五、工作区四约束复核

| 约束 | 结论 | 证据 |
|---|---|---|
| 只改点名文件 | 功能改动全部在白名单内；`.facet-acp-sessions.json` 是会话簿记噪声，**不在**白名单，提交时必须排除 | `git status --porcelain`：`server/tide-task-plan.js`、`lib/story-evidence-decl.js`、change 文档、`server/gate-command-shell-dialect.test.js`、`tmp/verifier-m1-probe.mjs` 均在白名单；`.facet-acp-sessions.json` 不在 |
| 未跑全量测试 | 满足 | 实现只跑单文件 + 4 套回归；我复跑计数一致 |
| 未合并 main | 满足 | HEAD == 基线，`git rev-list --count 3f24850a3..HEAD` → 0；main 是基线祖先，本改动未进 main |
| 未 commit | 满足 | 本分支 0 提交，改动全在工作树（由 collector 提交白名单文件） |

## 六、我实际跑过什么（真实输出摘要）

1. `node --test server/gate-command-shell-dialect.test.js` → `tests 14 / pass 14 / fail 0`。
2. 回归复跑：`server/tide-task-plan.test.js` 50/50、`server/tide-gate-ci-not-applicable.test.js` 17/17、
   `lib/wave-ledger.test.js` 19/19、`lib/story-evidence-decl.test.js` 8/8——与 tasks.md 声称一致。
3. `node tmp/verifier-m1-probe.mjs` → 四种拼写 `accepted:false / acceptance_bang_unquoted`（line 7/8/5/6）；
   `quoted → target:"! grep -q residue f.txt"`；`plain → accepted`；`pack-form → pass`。
4. 全仓扫描（我自己的脚本，独立于 notes）：1156 个 yaml 命中 0；41 个真实 tasks.yaml → 40 加载、
   1 个基线同红 `yaml_invalid`；7 个真实 acceptance.yaml → 全部 ok。
5. `openspec validate gate-command-shell-dialect --strict` → valid。
6. CJS 通道冒烟：`require('./lib/story-evidence-decl.js').readAcceptanceDecl(临时目录)` →
   `false acceptance_bang_unquoted`（tide-regate 的 `requireNode` 路径可用）。
7. 缩进边界探针：`- command:` 的值行在 key 列时 YAML 自己报错（`yaml_invalid`），在 key+1 及以上
   守卫全部命中——行号阈值与 YAML 规则一致，无漏网。
8. 假阳性探针：见 §二（注释 / 块标量 / 跨行引号）与 §三（anchor / 显式键）。

## 七、CI 状态

`gh run list --repo FindDataTechnology/platform --commit 3f24850a3...` → `[]`，基线无任何 CI run。
本卡要求「未 commit」，因此 CI 在结构上不可能属于本卡证据；合并/验证环必须补一条真实 CI run
（或 snapshot 对拍）后才能放行。verifier 的 `verify-1797077428375.md` 已如实记 `ci: unknown`。

## 八、留痕

- 台账：`tide review-state bl-gate-command-shell-dialect--review --verdict fail --reasons "…" --db /Users/chengsishi/.facet/tide.db`。
- fd-memory：`tide/backlog-1797076223472-nefgou/review/gate-command-shell-dialect` 页。
