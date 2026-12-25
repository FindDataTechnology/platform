# review — bl-add-progress-digest--2.1

**verdict: fail (BLOCK)**

复核轮次：本轮（基线 972a24a03f18efa8c21ab81f0952ff315dc5b577 = worktree HEAD；交付提交 a0ea345c5 在 HEAD 祖先链，`git log a0ea345c5..HEAD -- scripts/tide-digest.mjs scripts/lib/progress-digest.mjs` 为空 → 实现未变）。

> 本卡验收 `file-contains` 要求 notes/review.md 含 `verdict: pass` 字面量。本结论是打回，按实际结论写 fail；该判据按预期判红，不是回归。admit 只读 wave_reviews，判词以 `tide review-state` 落账为准。

## 逐条对拍（specs/progress-digest/spec.md：3 Requirement / 5 Scenario）

| Scenario | 复跑命令 / 证据 | 结果 |
|---|---|---|
| 默认输出（spec.md:9-11） | `node scripts/tide.mjs digest` → rc=0，18 行 ≤30，`━━` 段头 4 次（产品面/在做什么/卡在哪/需拍板） | PASS |
| 负例：读不到台账（spec.md:13-15） | `node scripts/tide.mjs digest --db /tmp/rev-probe-missing-<pid>.db` → rc=2，正文「判不出：台账缺失 <path>」，事后 `test -e` = NO（tide.mjs:1105-1107 的 `dbPathOf(...,{create:false})` 未建空库） | PASS |
| 只缺 ci（spec.md:21-23） | 真库快照逐卡复算：ci 桶 6 卡，`gateMissingIds` 全 = `["ci"]`，acceptance 桶 20 卡无一混入；`node --test scripts/lib/progress-digest.test.mjs` → 19/19 rc=0（含 classifyGap 四类 + undetermined） | PASS |
| 负例：无 gate 记录（spec.md:25-27） | **FAIL**：ready 卡无 gate 事件被整卡丢弃，见下 must-fix 1 | BLOCK |
| 产品面一致性（spec.md:33-35） | `node scripts/tide.mjs digest --json` → product.totals `{stories:325,verified:82,blocked:19,ready:73,draft:151}`、source=`buildBoard`；`node scripts/tide.mjs blueprint list --json` 31 board 的 kpis 求和全等 | PASS |

## Must-fix（打回理由，含复跑命令与真实输出）

1. **R2 负例违反：ready 卡无 gate 记录被静默丢弃**（scripts/tide-digest.mjs:182-185；spec.md:25-27「计入判不出（无 gate 记录）」；design.md:24「不许静默计入任何一边」）。
   - 根因：`if (!(missing && missing.includes("ci"))) continue;` 在 `classifyGap` 之前过滤；`gateMissingIds(null) === null`（progress-digest.mjs:44-45），故无 gate 的 ready 卡直接跳过，永远到不了 undetermined 桶。
   - 真库负向对照（`$TMPDIR` 快照，同回合已删）：删 ready 卡 `bl-tide-reader-judge-right-tree--1.1` 的 4 条 `task.gate*` 事件后 `node scripts/tide-digest.mjs --json --db <snap>`：`stuck.count 29→28`、`ci.count 7→6`、`undetermined.count 0→0`——该卡消失而非归桶。
   - 正向对照（同快照）：删 blocked 卡 `bl-add-agent-harness-layer--2.1` 的 5 条 gate 事件 → `undetermined.count 0→1`、examples 点名该卡。证明 blocked 路径合规、ready 路径违规。
   - 历史：本场景在 wave_reviews 988/1009/2011/2122/2239 已反复打回；交付文件自 a0ea345c5 起零改动，未修。
   - 修复：ready 卡无 gate 时不得 `continue`，应进 stuckCards 由 classifyGap 归 undetermined；并补 IO 级钉测——现 19 条单测全测纯函数，成员过滤（tide-digest.mjs:180-187）零覆盖。

2. **1.2 声明产物 `decisions.md` 在基线树不存在**（tasks.yaml:26 files、tasks.yaml:34 acceptance `decisions-file-shape`）。
   - 复跑：`node -e "const s=require('fs').readFileSync('decisions.md','utf8'); ..."` → rc=1，`Error: ENOENT: no such file or directory, open 'decisions.md'`。
   - digest 本体诚实提示「无 decisions.md：待拍板项写进该文件，一行一项」，但 plan 里的 1.2 已声明该交付物且缺文件；补齐后再过审。

## Nice-to-have

- 补 IO 层测试覆盖 ready 无 gate → undetermined（当前单测只测纯函数）。
- `decisions.md` 落盘（根目录，格式 `- [ ] <一句话> · 需<谁> · <日期>`）。

## 工作区约束核对

- 只改点名文件：本轮未改任何 feature 代码；HEAD 与基线同 sha，无新 commit、无 merge main、未 commit。
- 测试：已跑 tasks.md 声明的单文件测试 `node --test scripts/lib/progress-digest.test.mjs` → 19/19 rc=0；未跑全量套件。
- 真库负向对照已做（见 must-fix 1），快照同回合删除；fd-memory MCP 本会话 ECONNREFUSED，`memory_write_page` 不可用，台账以 `tide review-state`（wave_reviews）落账。

**Verdict: BLOCK — reasons: must-fix 1 & 2。修复并复跑上述命令后再提交复审。**
