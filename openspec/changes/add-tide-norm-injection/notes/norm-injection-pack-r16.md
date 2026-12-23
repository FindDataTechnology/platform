# 1.2 pack 侧 · 第 16 轮（2026-12-23，卡 bl-add-tide-norm-injection--1.2）

> **结论：卡面四条 `command-succeeds` 全 rc=0（活树与干净档案同），但 1.2 只算部分交付：
> 三项 change 级 MUST 在提交态不成立，一项因白名单限制造不到。按 `subproject-task` /
> `verification-chain-must-reach-the-judge` 报回，`tasks.md` 1.2 不勾。**
>
> 已成立：①carrier 在 `skills[]`、frontmatter 可解析 ②四岗注入 / 两岗不注入 ③reviewer
> persona 与 fleet `promptTemplate` 已去「四条硬约束」、写「七条硬约束」并点名
> `subproject-task` ④两包 `cast --check` 绿 ⑤提交 sha 落 note。
> 未成立（事实，不豁免）：ⓐ carrier 3 256 字符 > spec 上限 2 500，且 2 500 与闸组④
> 「125 正名逐项相等」算术互斥（正名下界 2 682） ⓑ 提交态 carrier 的 `_Avoid_:` 对为 0
> （spec `:45` 要 ≥3） ⓒ reviewer 在 spec 字面 24k 预算下拿不到 carrier（真常量 32k） ⓓ
> `server/tide-topology.test.js:52` 仍钉 reviewer 三件技能（不在本卡白名单）。
> 另有口径冲突：tasks.md ③ 与 `tide-review-role/spec.md:12` 字面要「五条硬约束」，
> 而 `constraints/*.md` 实有 7 个、闸组②要求 N == 实有数 —— 见 §二之二。

- 卡：`bl-add-tide-norm-injection--1.2`（kind=implement, role=tide-implementer）
- 波次：`backlog-1797998890342-tbkpy2`
- paas worktree：`/Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt`
- paas 分支 / HEAD：`drive/add-tide-norm-injection` @ `57bafcef87e7c3dd377ecb927c6ec757c0394c2f`（= 卡基线）
- fleet-packs sibling：`/Users/chengsishi/finddata/fleet-packs` @ `HEAD = origin/main = f7d0b817d66553983904f095488589888cd4d33d`（`git ls-remote` 同 sha）
- 本卡白名单：`openspec/changes/add-tide-norm-injection/notes/`
- 观察时刻：2026-12-23T12:16:17+0800

## 一、卡面四条判据（活树 + 干净档案都跑了）

```bash
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt
bash -c 'grep -q "tide-norm-carrier" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo $?                                   # 0
bash -c '! grep -q "四条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json && grep -q "五条" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo $?   # 0
(cd ../fleet-packs && python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check \
  && python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check); echo $?                                                  # 0
grep -rq "fleet-packs" openspec/changes/add-tide-norm-injection/notes/; echo $?                                                       # 0
```

| # | 判据 | 活树 rc | 干净档案 rc | 说明 |
|---|---|---|---|---|
| 1 | `pack-has-carrier` | 0 | 0 | 提交态 `manifest.json:86` `"name": "tide-norm-carrier"`；四岗 `resources.skills` 命中（:136/:170/:200/:224） |
| 2 | `reviewer-norm-count-five` | 0 | 0 | **假绿（见 §二）** |
| 3 | `cast-check-green` | 0 | 0 | 两包均 `CHECK OK: manifest.json 与铸造结果逐字段一致` |
| 4 | `note-records-pack-sha` | 0 | 0 | 本文件即记录；sha 见文首与 §五 |

干净档案（不碰共享工作树；`git archive origin/main`）：

```bash
D=/tmp/norminject-r16-clean; rm -rf "$D"; mkdir -p "$D"
git -C ../fleet-packs archive origin/main | tar -x -C "$D"
(cd "$D" && python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check \
  && python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check); echo $?   # 0
```

```text
  packDependencies: 无（自包含舰队，纪律随模板自带）
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
ROLES_CHECK=0
FLEET_CHECK=0
```

manifest sha256（提交态）：

```text
90065df2b1654452ae07ccba32a5ce415cb984fa905c9df774aadb5430972bc7  tide-coding-roles/manifest.json
1f27151fefcde86596e7a0463c5012dfe97443aca256b61fa0091fcc45b875b3  tide-coding-fleet/manifest.json
```

## 二、AC2 是假绿（criterion-must-fire-on-real-data）

`grep -q "五条"` 在 roles manifest 里只命中 **2 处「subproject-task 第五条」序数**，
不是「五条硬约束」短语（实测 `五条硬约束` 在两包均 0 次）：

```bash
python3 - <<'PY'
import subprocess
for p in ['tide/tide-coding-roles/manifest.json','tide/tide-coding-fleet/manifest.json']:
    s=subprocess.run(['git','-C','../fleet-packs','show',f'origin/main:{p}'],capture_output=True,text=True).stdout
    print(p, '| 五条硬约束:', s.count('五条硬约束'), '| 七条硬约束:', s.count('七条硬约束'))
PY
```

```text
tide/tide-coding-roles/manifest.json | 五条硬约束: 0 | 七条硬约束: 3
tide/tide-coding-fleet/manifest.json | 五条硬约束: 0 | 七条硬约束: 2
```

负向对照（干净档案 + 只改条款数，不碰活树）：

```bash
FIX=/tmp/norminject-r16-ac2; rm -rf "$FIX"; mkdir -p "$FIX"
cp -R /tmp/norminject-r16-clean/tide "$FIX/tide"
python3 - "$FIX/tide/tide-coding-roles/manifest.json" "$FIX/tide/tide-coding-fleet/manifest.json" <<'PYINNER'
import sys
for p in sys.argv[1:]:
    s=open(p,encoding='utf-8').read().replace('七条硬约束','六条硬约束')
    open(p,'w',encoding='utf-8').write(s)
PYINNER
bash -c '! grep -q "四条硬约束" /tmp/norminject-r16-ac2/tide/tide-coding-roles/manifest.json /tmp/norminject-r16-ac2/tide/tide-coding-fleet/manifest.json && grep -q "五条" /tmp/norminject-r16-ac2/tide/tide-coding-roles/manifest.json'
echo "AC2_ON_WRONG_COUNT_RC=$?"     # 0 ← 卡面 AC2 与约束数无关
node scripts/check-tide-norm-drift.mjs --pack /tmp/norminject-r16-ac2
echo "GATE_ON_WRONG_COUNT_RC=$?"    # 1 ← 真判点会红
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

**建议**（不改卡，仅报回）：把 AC2 换成真判据，去掉假绿：

```bash
bash -c '! grep -q "四条硬约束\|五条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json \
  && grep -q "七条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json'
```

## 二之二、任务/规格字面「五条」与闸组②「== constraints 实有数」互相矛盾

本卡 tasks.md（第 8 行 ③）与 `specs/tide-review-role/spec.md:12` 都写 reviewer 应写
**「五条硬约束」**，但 `finddata/constraints/*.md` 实有 **7** 个，而
`specs/tide-norm-injection/spec.md:49` 的闸组②要求「N 条硬约束」N **== 实有文件数**：

```bash
ls ../constraints/*.md | wc -l                      # 7
grep -n '五条' openspec/changes/add-tide-norm-injection/specs/tide-review-role/spec.md | head -2
# 12: ...③工作区**五条**硬约束（判据真实数据触发 / ... 五条以 finddata/constraints/*.md 的实有文件为准...
```

因此提交态 pack 写的是「七条硬约束」（`roles manifest:194`、`fleet manifest:150`）——
**满足闸组②、但不满足 task/spec 字面的「五条」**。按现状，无论实施者选哪个数字，总有一边红。
这不是本卡能拍的板：需要提案岗把 tasks.md ③ 与 `tide-review-role/spec.md:12` 的「五条」
改成「N 条（= `constraints/*.md` 实有数，现 7）」或等价表述，使 spec 与闸同口径。
（`subproject-task` 作为第五条的历史事实保留为括注即可，不改序数事实。）

## 三、carrier 超长：2 500 与「125 正名逐项相等」算术互斥

判据源 `specs/tide-norm-injection/spec.md:7` / `:12`（≤2 500）与 `:16`（词汇节内联**全部**
正名/_Avoid_ 对）；闸组④按 `**正名**` 行逐项相等。

```bash
node openspec/changes/add-tide-norm-injection/notes/probe-norm-injection-1-2.mjs --pack /tmp/norminject-r16-clean
# rc=1，关键字段：
#   carrierChars=3256  carrierOver=756
#   nameLines=125  nameFloorChars=2682  specLimitSatisfiable=false
#   avoidPairs=0  materialized={landed:true, avoidPairs:0}
#   checks: s1_carrier_le_2500=false  s2_avoid_ge_3=false  s8_materialized_avoid_pairs=false
#           s3_four_roles=true  s4_count_matches_files=true  s6_real_budget=true  s6_spec_24k=false
```

算术事实：125 条 `**正名**` 行本身 2 682 字符 > 2 500 —— **不是压缩措辞能消除的**。
要同时满足 `:12` 与 `:16`，规格必须放宽上限或改组④口径（拍板项，见 §八）。

## 四、change 级 MUST 的真实状态（逐条）

| MUST | 来源 | 提交态事实 | 判定 |
|---|---|---|---|
| carrier ≤2 500 | `spec.md:7` / `:12` | `carrierChars=3256` | **FAIL**（算术不可满足，见 §三） |
| carrier 含 ≥3 组 `_Avoid_` 对 | `spec.md:45` | `avoidPairs=0`（`materialized.avoidPairs=0`） | **FAIL** |
| 四岗声明 / 两岗不声明 | `spec.md:30` | `holders=["tide-proposer","tide-implementer","tide-reviewer","tide-verifier"]`；dispatch/steward 无 | PASS |
| 注入预算 ≤24 000 | `spec.md:40` | 真常量 **32 000**（`facet/cli/facet.js:6020`）；按字面 24k reviewer `excluded=["tide-norm-carrier"]`（usedChars=21 448） | **FAIL（口径）** |
| 约束数与 constraints 实数一致 | `spec.md:63` | `declaredCounts=[7]`、`constraintsCount=7` | PASS |
| reviewer 四维（含词汇） | `specs/tide-review-role` + `tide-norm-injection` | persona `四个维度` 1 处、`词汇` 1 处、`七条硬约束` 1 处、`subproject-task` 1 处；fleet `promptTemplate` 同型（`七条硬约束` 1 / `词汇维` 1 / `_Avoid_` 1） | PASS |

真常量 32k 四岗实际注入（probe 真调 `buildPackSystemPrompt`）：

```text
tide-implementer  real 18209  excluded=[]                       | at24 18209  excluded=[]
tide-reviewer     real 24633  excluded=[]                       | at24 21448  excluded=["tide-norm-carrier"]
tide-verifier     real  7949  excluded=[]                       | at24  7949  excluded=[]
tide-proposer     real 20720  excluded=[]                       | at24 20720  excluded=[]
```

## 五、fleet-packs 提交链（本卡 ⑥）

```bash
git -C ../fleet-packs rev-parse HEAD origin/main
# f7d0b817d66553983904f095488589888cd4d33d
# f7d0b817d66553983904f095488589888cd4d33d
git -C ../fleet-packs ls-remote origin refs/heads/main          # 同 sha
for s in be30ec0 a903864 689524d; do
  git -C ../fleet-packs merge-base --is-ancestor $s origin/main && echo "$s ancestor=yes"
done
# be30ec0 ancestor=yes  feat(tide-roles): add tide-norm-carrier skill + fix 4->5 constraint count (add-tide-norm-injection 1.2)   2026-12-16
# a903864 ancestor=yes  cast(tide): 四岗注入 tide-norm-carrier + reviewer 四维五条 + 4→5 漂移修复                                2026-12-15
# 689524d ancestor=yes  pack(tide): 规范注入落地——carrier 压进 reviewer 24k 注入预算、硬约束数跟随 constraints 实有 7 条        2026-12-21
```

| sha | 日期 | 内容 | carrier 字符 / `_Avoid_:` 行 |
|---|---|---|---|
| `be30ec0` | 2026-12-16 | 首落 carrier + 4→5 | —（被 `689524d` 覆写） |
| `a903864` | 2026-12-15 | 四岗注入 + reviewer 四维「五条硬约束」+ 4→5 | 3 817 / 0 |
| `689524d2a7acac9d9c1de8cac8dae3e645cf0df2` | 2026-12-21 | carrier 压缩、约束数跟随 constraints 实有 7 条（「五条」→「七条」）；本卡交付主体 | 3 256 / 0 |

（时间倒序非提交先后——`a903864` 是 12-15、`be30ec0` 是 12-16、`689524d` 是 12-21；
三者都在 `origin/main` 祖先链里。`git log --oneline -6 -- tide/tide-coding-roles tide/tide-coding-fleet`
最新是 `65fae67`（dashboard 段，与本卡无关），无更晚的 1.2 主体改动。）

### 白名单之外的本卡不碰项（fleet-packs 活树有并行线未提交改动）

```bash
git -C ../fleet-packs status --short
#  M README.md
#  M marketing/content-studio/build.py
#  M marketing/content-studio/manifest.json
#  M marketing/content-studio/pack.json
#  M marketing/content-studio/skills/content-studio/SKILL.md
#  M tide/tide-coding-roles/cast.json
#  M tide/tide-coding-roles/manifest.json
#  M tide/tide-coding-roles/template.json
#  M tooling/validate_manifest.py
# ?? .facet-acp-sessions.json
# ?? wire/morning-brief-fleet/
```

这些改动均属并行工作线，**不属本卡**，未被触碰。

## 六、漂移闸与拓扑回归（本卡不修，点名给出）

```bash
node scripts/check-tide-norm-drift.mjs --self-test                           # 0  check-tide-norm-drift: self-test OK
node --test scripts/test-check-tide-norm-drift.mjs                           # 13 pass / 0 fail
node scripts/check-tide-norm-drift.mjs --pack /tmp/norminject-r16-clean      # 1  仅组①红（tide-planner）
node scripts/check-tide-norm-drift.mjs --pack ../fleet-packs                 # 1  组①红 + 组②红（.notes 里「一条可判的 UI 硬约束」被当约束数=1）
openspec validate add-tide-norm-injection --strict                           # 0  Change 'add-tide-norm-injection' is valid
FP_PACKS_ROOT=/tmp/norminject-r16-clean node --test server/tide-topology.test.js  # 29 pass / 1 fail（assert.deepEqual 三件 → 实际四件）
```

- 闸组①红：`ROLE_AGENTS.planner → tide-planner`（`scripts/tide-run-backlog.mjs:2731`）在
  pack 无该 agent —— 这是 `design.md` D6 的预期中间态，处置归在途 change。
- 闸组②红（仅活树）：`../fleet-packs/tide/tide-coding-roles/manifest.json` `.notes` 里的
  「…加了一条可判的 UI 硬约束」被 `COUNT_RE` 当作约束总数「1」。修法：改 `.notes` 措辞避开
  「N 条…硬约束」形态；该文件不在本卡白名单（`notes/` 之外），报回。
- 拓扑回归：`server/tide-topology.test.js:52` 仍钉 reviewer 恰好三件技能，pack 已四件。该文件
  不在本卡白名单，需拆 paas 侧卡或扩白名单。

## 七、本轮产出与未改项

| 文件 | 性质 |
|---|---|
| `openspec/changes/add-tide-norm-injection/notes/norm-injection-pack-r16.md` | 本轮记录（卡 1.2 ⑥ + 四项 MUST 实况） |

未改：fleet-packs 三文件、`tasks.md`、`tasks.yaml`、`specs/`、`.github/workflows/ci.yml`、
`server/tide-topology.test.js`、`scripts/check-tide-norm-drift.mjs`。
`tasks.md` 1.2 保持未勾选：卡面 rc=0 不等于 §三/§四/§六 的 change 级 MUST 成立。

## 八、解除条件（报回调度岗 / 主理人）

1. **carrier 上限拍板**：`spec.md:7/:12` 的 2 500 与 `spec.md:16` 的「125 正名逐项相等」算术互斥
   （下界 2 682）。放宽上限、或把闸组④改抽样，二者同改并写到同一 change 里；否则无论谁实施都
   过不了 §三。
2. **提交态 `_Avoid_` 对 ≥3**：把活树那版含 5 行 `_Avoid_` 的 carrier 由其所属工作线提交并推送；
   否则 `spec.md:45` 恒红（提交态 `avoidPairs=0`）。
3. **卡判据换真判据**：`reviewer-norm-count-five` 换成漂移闸组②或全词匹配（§二给命令），
   消除「第五条」假绿。
4. **预算口径对齐**：change 文本的 24k 改真常量 32k（`spec.md:7/:40`、`proposal.md`、`design.md`），
   或把常量改回 24k 并接受 reviewer 拿不到 carrier。
5. **`.notes` 措辞**：改 `../fleet-packs/tide/tide-coding-roles/template.json` 的 `notes`（活树
   manifest 源于它）避开「N 条…硬约束」形态，使闸组②在活树也绿。
6. **拓扑测试**：拆 paas 侧卡（或扩白名单）在 `server/tide-topology.test.js:52` 追加
   `tide-norm-carrier`，以 `node --test server/tide-topology.test.js` 由红转绿为判据。
7. **planner 漂移**：由在途 change 择一处置（加 agent 或删 `ROLE_AGENTS.planner`），使闸组①转绿。

上述 1/2/3/4/5/6 全属白名单之外（pack 三文件、`specs/`、`proposal.md`、`design.md`、
`server/`、`scripts/`），按 `subproject-task` 报回，不越界改。

## 九、复跑清单

```bash
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt
# 卡面四条（活树）
bash -c 'grep -q "tide-norm-carrier" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo $?
bash -c '! grep -q "四条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json && grep -q "五条" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo $?
(cd ../fleet-packs && python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check \
  && python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check); echo $?
grep -rq "fleet-packs" openspec/changes/add-tide-norm-injection/notes/; echo $?
# 干净档案（提交态，不碰并行工作树）
D=/tmp/norminject-r16-clean; rm -rf "$D"; mkdir -p "$D"
git -C ../fleet-packs archive origin/main | tar -x -C "$D"
node scripts/check-tide-norm-drift.mjs --self-test
node --test scripts/test-check-tide-norm-drift.mjs
node scripts/check-tide-norm-drift.mjs --pack "$D"; echo "CLEAN_GATE=$?"
node openspec/changes/add-tide-norm-injection/notes/probe-norm-injection-1-2.mjs --pack "$D"; echo "PROBE_CLEAN=$?"
openspec validate add-tide-norm-injection --strict
FP_PACKS_ROOT="$D" node --test server/tide-topology.test.js
# AC2 负向对照
FIX=/tmp/norminject-r16-ac2; rm -rf "$FIX"; mkdir -p "$FIX"; cp -R "$D/tide" "$FIX/tide"
python3 - "$FIX/tide/tide-coding-roles/manifest.json" "$FIX/tide/tide-coding-fleet/manifest.json" <<'PY'
import sys
for p in sys.argv[1:]:
    s=open(p,encoding='utf-8').read().replace('七条硬约束','六条硬约束')
    open(p,'w',encoding='utf-8').write(s)
PY
bash -c '! grep -q "四条硬约束" /tmp/norminject-r16-ac2/tide/tide-coding-roles/manifest.json /tmp/norminject-r16-ac2/tide/tide-coding-fleet/manifest.json && grep -q "五条" /tmp/norminject-r16-ac2/tide/tide-coding-roles/manifest.json'; echo "AC2_ON_WRONG_COUNT_RC=$?"   # 0 = 假绿
node scripts/check-tide-norm-drift.mjs --pack /tmp/norminject-r16-ac2; echo "GATE_ON_WRONG_COUNT_RC=$?"                                 # 1 = 真判点
```
