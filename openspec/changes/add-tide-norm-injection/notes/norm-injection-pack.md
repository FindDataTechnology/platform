# 1.2 pack 侧 · 交付记录（`add-tide-norm-injection`）

> 本文件是 `tasks.md` 1.2 ⑥ 点名的交付物（「提交 sha 与两次 `--check` 输出抄进
> `notes/norm-injection-pack.md`」）。上一轮之前该文件一直缺位，pack 改动只散落在
> `norm-injection-pack-r16/r17.md` 的叙述里。
>
> **结论一行**：卡面四条命令判据在活树 rc=0（其中 AC2 是假绿，见 §2）；1.2 的实质内容已由
> fleet-packs `origin/main` 的三个提交落地（§3）；但 change 级仍有 3 项 MUST 不成立（§5），
> 其中载体长度一项是**算术不可满足**（地板 2681 > 上限 2500，§5.1，可复跑探针），须提案岗裁决。

- 卡：`bl-add-tide-norm-injection--1.2`（kind=implement，role=tide-implementer）
- 波次：`backlog-1798052400477-77gek3`
- paas worktree：`/Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt`
- paas 分支 / HEAD：`drive/add-tide-norm-injection` @ `d2a8c81e039ceb9556331c5e3084842bf5ed5867`
  （卡基线 `5642421616cdbc4ee4c1678f256aebf2f89d54ed` 之上）
- fleet-packs sibling：`/Users/chengsishi/finddata/fleet-packs`，
  `HEAD = origin/main = f7d0b817d66553983904f095488589888cd4d33d`（`git ls-remote origin refs/heads/main` 同 sha）
- fleet-packs 活树另有并行未提交改动（`README.md`、`marketing/content-studio/*`、
  `tooling/validate_manifest.py`，以及 roles 三件里的 `tide-ui-migration`/UI 约束/playbook 内容）——
  **本卡未触碰、未提交**，理由见 §5.2
- 本轮边界：写本文件 + `notes/probe-carrier-floor.mjs`；未改 pack、未改 spec、**未 `git commit`**；
  `tasks.md` 的 1.2 复选框**未勾**（本卡白名单只有 `notes/`，见 §6）

复跑前置（本机 PATH 被环境写成字面量，每条命令前需引导）：

```bash
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin"
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt
```

## 一、卡面四条判据（原样命令 + 本轮真实输出）

```bash
bash -c 'grep -q "tide-norm-carrier" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo "ac1=$?"
bash -c '! grep -q "四条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json && grep -q "五条" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo "ac2=$?"
bash -c 'cd ../fleet-packs && python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check && python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check'; echo "ac3=$?"
bash -c 'grep -rq "fleet-packs" openspec/changes/add-tide-norm-injection/notes/'; echo "ac4=$?"
```

```text
ac1=0
ac2=0        ← 假绿（§2）
ac3=0
ac4=0
```

## 二、AC2 是假绿：`五条` 命中序数，不命中条数（criterion-must-fire-on-real-data）

`grep -q "五条"` 命中的是 **「`subproject-task` 是后加的第五条」这个序数**，两包
`五条硬约束` 短语出现 0 次。负向对照（只改 `/tmp` 副本，不碰活树）：把两包三处
`七条硬约束` 改成 `六条硬约束` 后，**卡面 AC2 仍 rc=0**，而真判点 `check-tide-norm-drift.mjs`
组② rc=1 并逐处点名：

```bash
FIX=/tmp/norm-r18-ac2; rm -rf "$FIX"; mkdir -p "$FIX"
git -C ../fleet-packs archive origin/main | tar -x -C "$FIX"
python3 - <<'PY'
p="/tmp/norm-r18-ac2/tide/tide-coding-roles/manifest.json"
s=open(p,encoding="utf-8").read(); open(p,"w",encoding="utf-8").write(s.replace("七条硬约束","六条硬约束"))
PY
bash -c '! grep -q "四条硬约束" /tmp/norm-r18-ac2/tide/tide-coding-roles/manifest.json /tmp/norm-r18-ac2/tide/tide-coding-fleet/manifest.json && grep -q "五条" /tmp/norm-r18-ac2/tide/tide-coding-roles/manifest.json'; echo "AC2_ON_WRONG_COUNT_RC=$?"
node scripts/check-tide-norm-drift.mjs --pack /tmp/norm-r18-ac2; echo "GATE_ON_WRONG_COUNT_RC=$?"
```

```text
AC2_ON_WRONG_COUNT_RC=0
check-tide-norm-drift: group 1 role set drift: in ROLE_AGENTS not in pack [tide-planner]; in pack not in ROLE_AGENTS []
check-tide-norm-drift: group 2 tide-coding-roles/manifest.json .skills[9].content says 6 条硬约束, constraints/*.md has 7 file(s)
check-tide-norm-drift: group 2 tide-coding-roles/manifest.json .agents[3].description says 6 条硬约束, constraints/*.md has 7 file(s)
check-tide-norm-drift: group 2 tide-coding-roles/manifest.json .agents[3].persona says 6 条硬约束, constraints/*.md has 7 file(s)
check-tide-norm-drift: group 4 carrier inlines no `_Avoid_` alias at all — the high-risk alias copy is gone (vacuous green)
GATE_ON_WRONG_COUNT_RC=1
```

**为什么不能把 `五条` 真写进 pack**：`finddata/constraints/*.md` 实有 **7** 个（`subproject-task`
是第 5 个，其后又加了 `pattern-change-needs-blueprint-story`、`surveillance-subscribes-not-polls`），
写「五条」会让闸组②转红、也是事实错误。卡面 AC2 的期望值已过期，**建议换成真判据**（不改卡，仅报回）：

```bash
bash -c '! grep -q "四条硬约束\|五条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json \
  && grep -q "七条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json'
```

## 三、pack 提交 sha（1.2 实质内容的落地点）

三个提交都是 `origin/main = f7d0b81` 的祖先（`git -C ../fleet-packs merge-base --is-ancestor <sha> origin/main` 全部 rc=0）：

| sha | 日期 | 内容 |
|---|---|---|
| `a90386456fc1255e51608bcb08853e6e4171f4fa` | 2026-12-15 | 四岗注入 `tide-norm-carrier` + reviewer 四维（含词汇维）+ `四条`→`五条` 漂移修复 |
| `be30ec0` | 2026-12-16 | `tide-norm-carrier` 技能正文入 `skills[]` |
| `689524d2a7acac9d9c1de8cac8dae3e645cf0df2` | 2026-12-21 | carrier 压缩、约束数常量跟随 `constraints/*.md` 实有数（7）、两包重铸 |

提交态实测（`git -C ../fleet-packs archive origin/main` 解到 `/tmp/norm-r18-clean`，只读）：

```text
carrier_present=True  chars=3256  _Avoid_ 行=0
holders=['tide-implementer','tide-proposer','tide-reviewer','tide-verifier']   # dispatcher/steward 无
roles  七条硬约束=3  五条硬约束=0  四条硬约束=0
fleet  七条硬约束=2  五条硬约束=0  四条硬约束=0
```

活树（含并行未提交改动）同样是四岗、同样 `七条`，但 carrier `chars=3379`、`_Avoid_` 行=5。

## 四、两次 `--check` 输出（本轮真跑，逐字抄录）

```bash
cd ../fleet-packs
python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check; echo "roles_rc=$?"
python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check; echo "fleet_rc=$?"
```

```text
  packDependencies: 无（自包含舰队，纪律随模板自带）
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
roles_rc=0
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
fleet_rc=0
```

## 五、逐项状态（1.2 ①–⑥）

| # | tasks.md 1.2 分项 | 状态 | 判据 / 证据 |
|---|---|---|---|
| ① | `skills[]` 加 `tide-norm-carrier`（承诺 ≤2500 字符） | **部分**：技能在（3256 字，提交态）；长度 **算术不可满足** | §5.1 探针：地板 2681 > 2500 |
| ② | 四岗 `resources.skills` 加它，dispatch/steward 不加 | **成立** | 上表 `holders`；闸组③ 绿 |
| ③ | reviewer「四条」→「五条」并点名 `subproject-task` | **成立（以 7 为准）** | 提交态 `四条硬约束=0`、`七条硬约束=3`，persona 点名 `subproject-task` 为后加的第 5 条 |
| ④ | fleet reviewer `promptTemplate` 同改 | **成立** | 提交态 fleet `七条硬约束=2`、`四条硬约束=0` |
| ⑤ | `cast` 真铸两包 + `--check` 绿 | **成立** | §4 两次 `CHECK OK`、rc=0 |
| ⑥ | sha 与两次 `--check` 输出抄进 `notes/norm-injection-pack.md` | **成立** | 本文件 §3 + §4 |

### 5.1 载体长度与「125 正名逐项相等」互斥（BLOCKED → 提案岗）

`specs/tide-norm-injection/spec.md:7` 要 ≤2_500；同文件 `:21` 要正名集与两份 `CONTEXT.md`
Language 节并集**逐项相等**（125 条）。用闸自己的解析器算下界（新增探针，只读、可复跑）：

```bash
node openspec/changes/add-tide-norm-injection/notes/probe-carrier-floor.mjs --self-test; echo "SELFTEST_RC=$?"
node openspec/changes/add-tide-norm-injection/notes/probe-carrier-floor.mjs; echo "PROBE_RC=$?"
```

```text
probe-carrier-floor: self-test OK
SELFTEST_RC=0
正名数 = 125
地板（只有 **名** 一行，无标题/无反名/无技术节） = 2681 字符
每名平均 = 21.45 字符；spec 上限 = 2500
超出上限 = 181 字符；两条 MUST 可同时满足 = false
忠诚形态（逐条内联源里的 _Avoid_） = 6997 字符，覆盖反名条目 123/125
PROBE_RC=0
```

即：**只写 125 个 `**正名**`、一个标题、一个反名、一条技术指针都不写**，地板已是 2681，
比上限高 181。探针自证了两条负向事实，保证这不是「压得不够狠」：
①少一个正名 → 组④口径必红；②「一行塞多个名」（`**甲**、**乙**`）会被解析器整行丢弃
（`parseTermEntries(...).size === 0`），所以没有更紧的合法形状。

→ 需提案岗二选一：放宽上限（≥2681，建议 3000）或把组④从「逐项相等」改成「按风险子集抽查」。
本轮**不自行改 spec、不自行压正文**（压到 2681 仍需 3 组 `_Avoid_`，与上限仍冲突）。

### 5.2 提交态 carrier 的 `_Avoid_` 对 = 0，规格要 ≥3（BLOCKED → 包侧卡）

`specs/tide-norm-injection/spec.md:45` 与 `scripts/check-tide-norm-drift.mjs` 的
`MIN_CARRIER_AVOID_PAIRS=3` 都要求载体正文内联 ≥3 组反名；提交态实测 **0 组**，闸直接判「真空绿」：

```bash
node scripts/check-tide-norm-drift.mjs --pack /tmp/norm-r18-clean; echo "GATE_CLEAN_RC=$?"
node scripts/check-tide-norm-drift.mjs --pack ../fleet-packs;    echo "GATE_LIVE_RC=$?"
```

```text
# 提交态
group 1 role set drift: in ROLE_AGENTS not in pack [tide-planner]
group 4 carrier inlines no `_Avoid_` alias at all — the high-risk alias copy is gone (vacuous green)
GATE_CLEAN_RC=1
# 活树（含并行未提交的 5 组反名）
group 1 role set drift: in ROLE_AGENTS not in pack [tide-planner]
GATE_LIVE_RC=1
```

活树那 5 组反名**不能算 1.2 成立**：它与并行工作线的改动同处 `tide/tide-coding-roles/
{template,manifest,cast}.json` 三个文件里（含 `tide-ui-migration` 技能、UI 约束改写、运维
playbook），`git add <文件>` 必然把并行在途改动一起提交
（memory `git-add-sweeps-concurrent-session-work`）；整文件回退或部分暂存又会在 `template.json`
里造出半棵树。故本轮**不提交 pack**，把它作为包侧卡报回：需在 fleet-packs 侧独立提交
「carrier 补 ≥3 组 `_Avoid_` + 重铸两包 + `--check`」。

### 5.3 闸组①红：`ROLE_AGENTS.planner` 在 paas 侧、pack 无该 agent（design D6 预期中间态）

`scripts/tide-run-backlog.mjs` 的 `ROLE_AGENTS` 有 `planner → tide-planner`，pack `agents[]`
无此 id。design D6 已声明这是预期红，处置权在在途 change `tide-blueprint-change-impact`
（加 agent 或删映射，先落者为准）。本卡不替它拍板，也不把它算成 1.2 的缺陷。

### 5.4 预算常量口径过时（BLOCKED → 提案岗）

`design.md:8`、`specs/tide-norm-injection/spec.md:7/:40` 引 `PACK_PROMPT_SKILL_BUDGET=24_000`，
实测 `facet/cli/facet.js:6020` 为 `32_000`。按字面 24k 判，reviewer 岗越界约 0.7k；按真常量
32k，四岗均有余量。判据数字与实现脱节，须提案岗裁定以哪个为准（本卡不改 spec）。

## 六、边界与未做的事

- `tasks.md` 1.2 复选框**未勾**：本卡白名单仅 `openspec/changes/add-tide-norm-injection/notes/`，
  `tasks.md`、`openspec/.../specs/`、`../fleet-packs/**` 全在白名单外。按
  `subproject-task` 与「越界先报回」，不越界改。
- 未跑 `cast`（只跑 `--check`）：活树含并行在途内容，重铸会把别人的半成品写进 `manifest.json`。
- 未跑全量测试（本机 8GB，CI 是判事环）。

## 七、复跑清单（全部只读）

```bash
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin"
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt

# 卡面四条
bash -c 'grep -q "tide-norm-carrier" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo $?
bash -c '! grep -q "四条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json && grep -q "五条" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo $?
(cd ../fleet-packs && python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check \
  && python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check); echo $?
grep -rq "fleet-packs" openspec/changes/add-tide-norm-injection/notes/; echo $?

# 长度矛盾（本文件 §5.1 的算术）
node openspec/changes/add-tide-norm-injection/notes/probe-carrier-floor.mjs --self-test; echo $?
node openspec/changes/add-tide-norm-injection/notes/probe-carrier-floor.mjs; echo $?

# change 级语义（提交态干净档案）
D=/tmp/norm-r18-clean; rm -rf "$D"; mkdir -p "$D"
git -C ../fleet-packs archive origin/main | tar -x -C "$D"
node scripts/check-tide-norm-drift.mjs --pack "$D"; echo $?
```
