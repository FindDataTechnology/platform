# 审核岗证据 — bl-fix-dispatch-log-semantics--2.1

- verdict: **PASS**
- byRole: reviewer（tide-reviewer）
- at: 2026-12-12（波次 backlog-1797030916580-txtfx0）
- baseline: d779b16a7695a4430b2730e5cd3080b030bd64b3（= HEAD，工作树未提交）

## 一、spec 对拍（逐条）

- 本 change `.openspec.yaml` 声明 `skip_specs: true`，无 `specs/` delta；`openspec validate fix-dispatch-log-semantics --strict` → `Change 'fix-dispatch-log-semantics' is valid`（rc=0，INFO 明示零 delta 被接受）。故合同 = proposal 判据 + tasks.yaml acceptance。
- 判据 1：`node --test test/tide-budget-enforcement.test.mjs`（homebrew node v26.13.0）→ tests 3 / pass 3 / fail 0，rc=0。
- 判据 2：真跑 fixture（2 个 legacy change，无 tasks.yaml → 各 3 卡 = 6 卡）stdout：
  `[tide-run-backlog] dispatching 2 change(s) / 6 card(s) at 2026-12-11T23:27:45.878Z …`
  change 数 = 2（唯一 change），卡数 = 6 —— 语义正确。修点在 `scripts/tide-run-backlog.mjs:1870`（`new Set(built.map(...))`），摘要行 `:1871`。
- 测试正则未动：`test/tide-budget-enforcement.test.mjs:112` 仍是 `/dispatching 2 change\(s\)/`；`git status --porcelain test/` 为空（0 行）。

## 二、负向对照（判据真的会红）

- 取 `git archive d779b16a` 到 /tmp（软链 node_modules），把摘要行改回 buggy 形态 `dispatching ${built.length} change(s)`，同测试 → rc=1，
  `AssertionError: The input did not match /dispatching 2 change\(s\)/. Input: '[tide-run-backlog] dispatching 6 change(s) at …'`。
- 结论：判据在真实数据上触发、红绿可复现。

## 三、工作区四约束

1. 只改点名文件：实现改动仅 `scripts/tide-run-backlog.mjs`（tasks.yaml 1.1 files 点名）。
   越界项：`.facet-acp-sessions.json:1`（追加 facet-acp-mxjlt5x2-758dh6 等 ACP 会话 id）——ACP harness 遥测，非实现；`whitelistFor` 排除 `.json`（`:1291`），交付提交不会收它。**记不阻断、不得入库**。
   `openspec/changes/.../notes/verify-1797031549675.md` 为 verifier 证据，notes/ 允许。
2. 未跑全量：本轮只跑 `test/tide-budget-enforcement.test.mjs` + 相邻 `scripts/tide.test.mjs`（30/30 绿）。
3. 未合并 main：HEAD == 基线 d779b16a；`git rev-list --left-right --count gitee/main...HEAD` = 4/0（落后 4、领先 0）；无 MERGE_HEAD。
4. 未 commit：`git status` 仅 2 M + 1 notes ??，HEAD 未动。

## 四、代码质量发现（均为 should-fix / nice，无 must-fix）

1. **[should-fix] 工作树增量超出 proposal 且无测试钉住**：`:1871` 加了 ` / ${built.length} card(s)`，`:1861-1864` 心跳 pending 去重；proposal 写的是「一行修复」，tasks.md 2.1 记录也没提这两处。基线 archive 无这些改动时同测试 3/3 绿 → 验收命令对这个增量无判别力，删掉也不会红。
   复现：`git archive d779b16a | tar -x -C /tmp/... && node --test test/tide-budget-enforcement.test.mjs` → 3/3 绿（未含增量）。
   修法：要么在测试里钉住（如 `/dispatching 2 change\(s\) \/ 6 card\(s\)/`），要么退回 proposal 的一行形态。
2. **[should-fix] 心跳去重改的是「来不及打印」的路径**：`facetChatRunner.runTask` 用 `execFileSync`（`:1757`）阻塞事件循环，20s 定时器（`:1906`）在单卡慢回合里不触发。
   复现：FAKE_SLEEP_MS=25000、`--limit 1 --max-rounds 1` → 27s 真跑，stdout 无任何 `still running` 行（/tmp/dls2-review/hb.out）。
   修法：先让 runner 异步再宣称修心跳语义；否则别动这条显示行（无测试、无观测）。
3. **[nice-to-have] card(s) 数会高报**：`built.length` 是计划卡数，不是本轮实际派发数。
   复现：4 个 legacy change + `--limit 4` + TIDE_SESSION_MAX_LIVE=3 → `dispatching 4 change(s) / 12 card(s)`，而单轮上限 4、且 1 张被预算拒（`session_budget_refusals`）。
   修法：措辞改 planned，或在准入后打印。
4. **[nice-to-have] tasks.md 2.1 记录过期**：记录说 diff 只有 `:1435` / `:1705` 两处，这两处已在基线 d779b16a 里；当前工作树增量为 `:1861-1864` / `:1870-1871`。以最终文件内容为准判，记录应补。

## 五、复跑命令

```
export PATH="/opt/homebrew/bin:$PATH"
node --test test/tide-budget-enforcement.test.mjs        # 3/3 绿
node --test scripts/tide.test.mjs                        # 30/30 绿
```
