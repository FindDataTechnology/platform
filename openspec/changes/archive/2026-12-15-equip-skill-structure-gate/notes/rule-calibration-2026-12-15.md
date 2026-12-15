# 六规则在真实技能上的校准样本（2026-12-15 深夜，协调岗实测）

用 grep 粗探（计数 >0 即命中）对三份真实技能跑六规则，作为 1.1 实施时的规则校准输入：

| 规则 | tide-status | facet-chat | openspec-apply-change |
|---|---|---|---|
| ENTRY_SELFCHECK | ✓(1) | ✗(0) | ✓(1) |
| INPUT_CONTRACT | ✗(0) | ✓(1) | ✓(1) |
| HANDLE_STATES | ✓(1) | ✗(0) | ✓(8) |
| OUTPUT_CONTRACT | ✗(0) | ✗(0) | ✗(0) |
| GUARDRAILS | ✓(1) | ✓(1) | ✓(1) |
| ENTRY_TYPES | ✗(0) | ✗(0) | ✓(2) |

## 关键校准结论

1. **OPENSPEC-APPLY-CHANGE 自身没有显式「Output On Success」标题**——那个块在
   `openspec-archive-change` 里。apply 的收尾契约是隐含的：「Mark the task
   complete … Rerun the apply instructions and confirm that task is now done and
   progress changed」——这是**验证回环**而非输出块。因此 OUTPUT_CONTRACT 的
   判定 MUST 接受两种形态之一：显式输出块（Output On Success / 完成后报告什么）
   或收尾验证回环（每步做完重跑指令确认状态变化）。只认标题会把参照系判红，
   正是 `REFERENCE_UNDERFIT` 要抓的过严形态。
2. **ENTRY_SELFCHECK 在 facet-chat 上应该可以命中**——它有「第 0 步：入口自检」
   吗？没有；但 facet-chat 的环境探测是 `facet doctor` 形式写在正文里。判定
   SHOULD 接受「首段或前 20 行内的探测命令」而不是只认「第 0 步」字样。
3. **HANDLE_STATES 在 tide-status 上误命中**：它命中的是「失败怎么办」一节的
   散文，而非 state→动作分支对。判定 SHOULD 要求至少两个形如
   「状态/情形 → 动作」结构（列表项里冒号两侧或 `- **X**：动作` 形态），
   README 式散文不算。
4. **ENTRY_TYPES 是 openspec 独有的**（Auto-selected / Explicit 分支）；tide 技能
   全部无此结构。判定可保留为规则，但 ratchet 白名单初期会把 7+4 全部标债——
   这是预期的消债面。

## 给 1.1 实施岗的用法

- 用本文件作正负例底座：上面三份文件是真实 fixture（openspec 是参照系，
  tide/facet 是对象）。
- 先跑 `--reference-dir ~/.claude/skills` 对 openspec-* 五份，校准到 ≥4/5 命中
  再定稿正则；达不到就放宽规则，不要改参照系。
- tide-status 必须报出 INPUT_CONTRACT / OUTPUT_CONTRACT / ENTRY_TYPES 三红
  （HANDLE_STATES 按第 3 条收紧后也应报红）。
