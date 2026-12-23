# 1.2 pack 侧 · 第 17 轮（2026-12-23，卡 bl-add-tide-norm-injection--1.2）

> **结论：卡面四条 `command-succeeds` 在活树与提交态干净档案都 rc=0；但 change 级 MUST 仍有
> 5 处事实未成立或口径冲突（①长度×正名集算术互斥 ②`_Avoid_` 缺口 ③planner 在途 ④五条 vs 七条
> ⑤24k 常量已过时）。
> 本卡白名单只有 `openspec/changes/add-tide-norm-injection/notes/`，改不动 fleet-packs 与 spec，
> 因此 `tasks.md` 1.2 **保持未勾选**，按 `verification-chain-must-reach-the-judge` 报回。**
>
> 本轮无新增 pack 代码：1.2 主体（carrier 技能、四岗注入、reviewer 4→5→7 对齐、两包 `cast`）
> 已在 fleet-packs `origin/main` 的 `a903864` / `be30ec0` / `689524d` 落地（§三）；
> 本轮交付 = 把「卡面全绿」与「change 级未成立」分开的真实证据（本文件）。

- 卡：`bl-add-tide-norm-injection--1.2`（kind=implement, role=tide-implementer）
- 波次：`backlog-1798018482930-bk0qnz`
- paas worktree：`/Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt`
- paas 分支 / HEAD：`drive/add-tide-norm-injection` @ `365be470184be8ad30509a0d81bdb35eb2b370ab`
  （= 卡基线 `13d45aaec0fb` 之上的 1.1 交付提交）
- fleet-packs sibling：`/Users/chengsishi/finddata/fleet-packs` @
  `HEAD = origin/main = f7d0b817d66553983904f095488589888cd4d33d`；`git ls-remote origin refs/heads/main`
  同 sha（活树另有并行未提交改动，见 §五，本卡未触碰）
- 观察时刻：2026-12-23T17:54+0800
- 本轮边界：只读证据 + 写本 notes 文件；未改 pack、未改 spec、未 `git commit`、未勾 `tasks.md`

## 一、卡面四条判据（原样命令 + 活树 rc）

```bash
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt
bash -c 'grep -q "tide-norm-carrier" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo "ac1=$?"
bash -c '! grep -q "四条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json && grep -q "五条" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo "ac2=$?"
bash -c 'cd ../fleet-packs && python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check && python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check'; echo "ac3=$?"
bash -c 'grep -rq "fleet-packs" openspec/changes/add-tide-norm-injection/notes/'; echo "ac4=$?"
```

```text
ac1=0
ac2=0
ac3=0
ac4=0
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
```

提交态干净档案（`git archive origin/main` 解到 `/tmp/norm-r17-clean`，不碰并行工作树）同样全绿：

```bash
D=/tmp/norm-r17-clean; rm -rf "$D"; mkdir -p "$D"
git -C ../fleet-packs archive origin/main | tar -x -C "$D"
bash -c 'grep -q "tide-norm-carrier" /tmp/norm-r17-clean/tide/tide-coding-roles/manifest.json'; echo "clean_ac1=$?"
bash -c '! grep -q "四条硬约束" /tmp/norm-r17-clean/tide/tide-coding-roles/manifest.json /tmp/norm-r17-clean/tide/tide-coding-fleet/manifest.json && grep -q "五条" /tmp/norm-r17-clean/tide/tide-coding-roles/manifest.json'; echo "clean_ac2=$?"
(cd /tmp/norm-r17-clean && python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check \
  && python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check); echo "clean_ac3=$?"
```

```text
clean_ac1=0
clean_ac2=0
clean_ac3=0
  packDependencies: 无（自包含舰队，纪律随模板自带）
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
```

提交态 manifest sha256（与 r14/r16 记录一致）：

```text
90065df2b1654452ae07ccba32a5ce415cb984fa905c9df774aadb5430972bc7  tide-coding-roles/manifest.json
1f27151fefcde86596e7a0463c5012dfe97443aca256b61fa0091fcc45b875b3  tide-coding-fleet/manifest.json
```

## 二、AC2 仍是假绿（criterion-must-fire-on-real-data）

`grep -q "五条"` 命中的是 **「subproject-task 第五条」序数**，两包 `五条硬约束` 短语 0 次：

```bash
(cd /tmp/norm-r17-clean && grep -c '五条硬约束' tide/tide-coding-roles/manifest.json; \
  grep -c '七条硬约束' tide/tide-coding-roles/manifest.json; \
  grep -c '七条硬约束' tide/tide-coding-fleet/manifest.json)
```

```text
0     # 五条硬约束（roles）
3     # 七条硬约束（roles）
2     # 七条硬约束（fleet）
```

负向对照（只改副本，不碰活树）：把两包 `七条硬约束` 改成 `六条硬约束` 后，**卡面 AC2 仍 rc=0**，
而真判点 `check-tide-norm-drift.mjs` 组② rc=1 并点名 5 处：

```bash
FIX=/tmp/norm-r17-ac2; rm -rf "$FIX"; mkdir -p "$FIX"; cp -R /tmp/norm-r17-clean/tide "$FIX/tide"
python3 - "$FIX/tide/tide-coding-roles/manifest.json" "$FIX/tide/tide-coding-fleet/manifest.json" <<'PY'
import sys
for p in sys.argv[1:]:
    s = open(p, encoding="utf-8").read().replace("七条硬约束", "六条硬约束")
    open(p, "w", encoding="utf-8").write(s)
PY
bash -c '! grep -q "四条硬约束" /tmp/norm-r17-ac2/tide/tide-coding-roles/manifest.json /tmp/norm-r17-ac2/tide/tide-coding-fleet/manifest.json && grep -q "五条" /tmp/norm-r17-ac2/tide/tide-coding-roles/manifest.json'; echo "AC2_ON_WRONG_COUNT_RC=$?"
node scripts/check-tide-norm-drift.mjs --pack /tmp/norm-r17-ac2; echo "GATE_ON_WRONG_COUNT_RC=$?"
```

```text
AC2_ON_WRONG_COUNT_RC=0
check-tide-norm-drift: group 1 role set drift: in ROLE_AGENTS not in pack [tide-planner]; in pack not in ROLE_AGENTS []
check-tide-norm-drift: group 2 tide-coding-roles/manifest.json .skills[9].content says 6 条硬约束, constraints/*.md has 7 file(s)
check-tide-norm-drift: group 2 tide-coding-roles/manifest.json .agents[3].description says 6 条硬约束, constraints/*.md has 7 file(s)
check-tide-norm-drift: group 2 tide-coding-roles/manifest.json .agents[3].persona says 6 条硬约束, constraints/*.md has 7 file(s)
check-tide-norm-drift: group 2 tide-coding-fleet/manifest.json .description says 6 条硬约束, constraints/*.md has 7 file(s)
check-tide-norm-drift: group 2 tide-coding-fleet/manifest.json .fleet.members[3].cadence.promptTemplate says 6 条硬约束, constraints/*.md has 7 file(s)
GATE_ON_WRONG_COUNT_RC=1
```

建议换真判据（不改卡，仅报回）：

```bash
bash -c '! grep -q "四条硬约束\|五条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json \
  && grep -q "七条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json'
```

## 三、提交态 pack 里 1.2 已落地的事实（含 sha）

fleet-packs `origin/main = f7d0b817d665`；下列三个提交都是它的祖先
（`git -C ../fleet-packs merge-base --is-ancestor <sha> origin/main` 均 rc=0）：

| sha | 日期 | 内容 |
|---|---|---|
| `a90386456fc1255e51608bcb08853e6e4171f4fa` | 2026-12-15 | 四岗注入 `tide-norm-carrier` + reviewer 四维 + 4→5 漂移修复（1.2 主体首落） |
| `be30ec0` | 2026-12-16 | `tide-norm-carrier` 技能首入 `skills[]` + 4→5 |
| `689524d2a7acac9d9c1de8cac8dae3e645cf0df2` | 2026-12-21 | carrier 压缩、约束数常量跟随 `constraints/*.md` 实有 7 条、两包重铸 |

提交态实测（`/tmp/norm-r17-clean`）：

```text
carrier_chars        3256
name_lines            125
avoid_lines             0
reviewer_skills       ['tide-openspec-workflow', 'ponytail-review', 'ocr-code-review-delegate', 'tide-norm-carrier']
reviewer persona      「五条硬约束」无、「七条硬约束」有
fleet promptTemplate  「七条硬约束」有
holders               tide-proposer / tide-implementer / tide-reviewer / tide-verifier（dispatch/steward 无）
```

## 四、change 级 MUST 在提交态仍未成立（逐项，带判据源）

### ① carrier 正文 3 256 > 规格 2 500，且与「125 正名逐项相等」算术互斥

- 判据源：`openspec/changes/add-tide-norm-injection/specs/tide-norm-injection/spec.md:7`（≤2_500）、
  `:21`（正名集合与两份 CONTEXT 并集逐项相等）；闸组④消费 `scripts/check-tide-norm-drift.mjs`
  的正名逐行解析（`NAME_RE`）。
- 实测：carrier 3 256 字符；125 条 `**正名**` 行本身下界 **2 682** > 2 500 → **不可满足**，
  不是压缩措辞能消除的（探针字段 `specLimitSatisfiable=false`、`carrierOver=756`）。
- 结论：需要提案岗放宽上限或改组④口径（拍板项）；实施侧无论怎么写都必有一边红。

### ② 提交态 carrier 内联 `_Avoid_` 对 = 0，规格要 ≥3

- 判据源：`spec.md:45`（物化后正文含至少 3 组）、`scripts/check-tide-norm-drift.mjs:25`
  （`MIN_CARRIER_AVOID_PAIRS=3`）。
- 实测闸：`node scripts/check-tide-norm-drift.mjs --pack /tmp/norm-r17-clean` → rc=1：

```text
check-tide-norm-drift: group 1 role set drift: in ROLE_AGENTS not in pack [tide-planner]; in pack not in ROLE_AGENTS []
check-tide-norm-drift: group 4 carrier inlines 0 _Avoid_ pair(s), spec requires >=3
```

- 修法可算：三条最短反名（`门面 (Facade)` / `线归属 (Line membership)` / `失联（Missing）`）
  合计约 50 字符，加进去闸组④仍绿；但 carrier 在 3 256 上再加只会离 2 500 更远（与 ① 同一拍板）。

### ③ 闸组①红：`ROLE_AGENTS.planner → tide-planner` 在 paas 侧、pack 无此 agent

- 判据源：`scripts/tide-run-backlog.mjs:2731`；提交态 pack `agents[].id` 仅 7 岗
  （`tide-dispatch/proposer/implementer/reviewer/verifier/steward/operator`）。
- 设计上这是 **预期中间态**（`design.md` D6）：处置权在在途 change `tide-blueprint-change-impact`
  （加 agent 或删映射），两条 change 先落者为准；本卡不替它拍板。

### ④ 规格字面「五条硬约束」与闸组②「== constraints 实有数」互相矛盾

- `openspec/changes/add-tide-norm-injection/tasks.md:8` ③ 与
  `specs/tide-review-role/spec.md:12`（及其 Scenario `:16`）写「五条」；
  `finddata/constraints/*.md` 实有 **7** 个；`specs/tide-norm-injection/spec.md:49` 的闸组②
  要求 N == 实有文件数。
- 提交态 pack 写「七条」→ 满足闸组②、不满足本卡 tasks 字面「五条」。
  按现状无论选哪个数字总有一边红 → 需提案岗把 tasks/ spec 的「五条」改成
  「N 条（= `constraints/*.md` 实有数，现 7）」，`subproject-task` 作为第五条的历史事实进括注。

### ⑤ 设计引用的预算常量过时：真常量 32 000，不是 24 000

- `design.md:8` 与 `spec.md:7` / `:40` 引 `PACK_PROMPT_SKILL_BUDGET=24_000`；
  真值 `facet/cli/facet.js:6020` 为 `32_000`。
- 探针真调 `buildPackSystemPrompt`（`notes/probe-norm-injection-1-2.mjs`）在提交态：

| 岗 | 真常量 32k usedChars | 字面 24k usedChars | 24k 下 carrier 是否被挤出 |
|---|---|---|---|
| tide-implementer | 18 203 | 18 203 | 否 |
| tide-reviewer | 24 627 | 21 442 | **是**（`excluded: ["tide-norm-carrier"]`） |
| tide-verifier | 7 943 | 7 943 | 否 |
| tide-proposer | 20 714 | 20 714 | 否 |

  reviewer 在字面 24k 下超出 698 字符 → spec `:40` 的 24k 判据在 reviewer 上必红；
  真常量 32k 下四岗均注入成功。需提案岗裁定「判据跟真常量」还是「压 reviewer 其他技能」。

## 五、并行工作树事实（未触碰，仅记录）

`git -C ../fleet-packs status --short -- tide/` 显示 roles 三件有**未提交**改动（mtime 2026-12-23 08:22）：

```text
 M tide/tide-coding-roles/cast.json
 M tide/tide-coding-roles/manifest.json
 M tide/tide-coding-roles/template.json
```

活树 carrier 3 379 字符、`_Avoid_` 行 5 条；提交态 3 256 字符、0 条。该未提交改动同时含
`tide-ui-migration` 技能、UI 约束改写与运维 playbook 等（属并行工作线），**不是本卡可提交的交付**：
本卡白名单仅 `notes/`，且判事只看提交态。按 `verification-chain-must-reach-the-judge`，
活树的 5 条 `_Avoid_` 不能算 1.2 成立——它还没到 origin/main。

## 六、本轮真跑的测试（受影响的单文件，非全量）

```bash
node scripts/check-tide-norm-drift.mjs --self-test; echo "SELFTEST_RC=$?"
node --test scripts/test-check-tide-norm-drift.mjs; echo "GATETEST_RC=$?"
FP_PACKS_ROOT=/tmp/norm-r17-clean node --test server/tide-topology.test.js; echo "TOPOTEST_RC=$?"
node openspec/changes/add-tide-norm-injection/notes/probe-norm-injection-1-2.mjs --pack /tmp/norm-r17-clean; echo "PROBE_RC=$?"
```

```text
SELFTEST_RC=0     # check-tide-norm-drift: self-test OK
GATETEST_RC=0     # tests 15 / pass 15 / fail 0（6.2s）
TOPOTEST_RC=0     # tests 50 / pass 50 / fail 0（0.70s，干净档案 pack）
PROBE_RC=1        # ok=false：s1_carrier_le_2500=false, s2_avoid_ge_3=false,
                  # s3_four_roles=true, s4_count_matches_files=true,
                  # s5_ac2_carries_count=false, s7_spec_limit_satisfiable=false,
                  # s6_real_budget=true, s6_spec_24k=false
```

探针关键字段（提交态）：`carrierChars=3256`、`nameLines=125`、`nameFloorChars=2682`、
`avoidPairs=0`、`materialized={landed:true, avoidPairs:0}`、
`holders=[proposer, implementer, reviewer, verifier]`。

## 七、复跑清单

```bash
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt
# 卡面四条（活树）
bash -c 'grep -q "tide-norm-carrier" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo $?
bash -c '! grep -q "四条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json && grep -q "五条" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo $?
(cd ../fleet-packs && python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check \
  && python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check); echo $?
grep -rq "fleet-packs" openspec/changes/add-tide-norm-injection/notes/; echo $?
# change 级语义（提交态干净档案）
D=/tmp/norm-r17-clean; rm -rf "$D"; mkdir -p "$D"
git -C ../fleet-packs archive origin/main | tar -x -C "$D"
node scripts/check-tide-norm-drift.mjs --pack "$D"; echo $?
node openspec/changes/add-tide-norm-injection/notes/probe-norm-injection-1-2.mjs --pack "$D"; echo $?
FP_PACKS_ROOT="$D" node --test server/tide-topology.test.js; echo $?
```

## 八、报回调度岗（按约束点名）

| 约束 | 事实 |
|---|---|
| `subproject-task` | 要修的口径都在白名单外：fleet-packs 两包（carrier 长度 / `_Avoid_` / 预算）、`openspec/.../specs` 与 `tasks.md` 的「五条」口径；`server/tide-topology.test.js` 已随 `12a2c4ae29` 改成「下限 + 独占」判据（本轮 50/50 绿）。需拆包侧卡 + 提案岗卡。 |
| `verification-chain-must-reach-the-judge` | 判事环 = 提交态 pack + `check-tide-norm-drift.mjs`；活树有并行未提交 carrier（5 条 `_Avoid_`），未到 origin/main 不能算成立。 |
| `criterion-must-fire-on-real-data` | 卡面 AC2 对「约束数写错」不红（负向对照 rc=0 已证），真判点是闸组②。 |
| `pattern-change-needs-blueprint-story` | proposal 头 `story: none` + `story_exempt_reason` 已在（机制面），本卡不重复裁。 |

**解除条件（建议）**：

1. 提案岗把 `spec.md` 的 2 500 上限与「125 正名逐项相等」改成同一口径（放宽上限或改组④）；
   同时把 `tasks.md:8` ③ / `tide-review-role/spec.md:12,:16` 的「五条」改成「N 条（实有数）」。
2. 包侧卡（白名单含 `../fleet-packs/tide/...`）：提交态 carrier 补 ≥3 条 `_Avoid_`、按拍板后的上限压长度、
   重铸两包并 `--check`，把新 sha 与两次输出抄进本目录。
3. 处理 `ROLE_AGENTS.planner`（在途 change 择一：加 `tide-planner` agent 或删映射）使闸组①转绿。
