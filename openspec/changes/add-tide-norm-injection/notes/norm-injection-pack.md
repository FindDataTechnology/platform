# 1.2 · pack 侧交付记录（`add-tide-norm-injection`）

> 本文件是 `tasks.md` 1.2 ⑥ 点名的交付物（「提交 sha 与两次 `--check` 输出抄进
> `notes/norm-injection-pack.md`」），也是本卡（`bl-add-tide-norm-injection--1.2`）在
> paas worktree 里唯一的可观测交付面（design D7：`fleet-packs` 是另一个 git 仓，其变更
> 天然不在 run worktree 的 changedFiles 里）。

**结论一行**：卡面四条命令在活树 **rc=0 全绿**（第 19 轮 14:17 复核同；第 18 轮 14:02 复核同；干净档案同），但其中
**AC2 是假绿**（卡写「五条」、实况是 `constraints/*.md` 现 **7** 个，pack 写 `七条硬约束`；
`五条` 只命中序数句，不命中条数，§2）。1.2 的 ②③④⑤⑥ 分项成立，**①（正文 ≤2_500 字符）
算术不可满足**——只写 125 个正名一行的地板已是 **2_682** 字符（§4），须提案岗裁决。真实判事环
`check-tide-norm-drift.mjs` 在活树与提交态**都** rc=1：组①（`planner` 双账漂移，design D6
预期中间态）；提交态另有组④（`_Avoid_` 反名未进提交，§3.2）。

- 卡：`bl-add-tide-norm-injection--1.2`（kind=implement，role=tide-implementer）
- 波次：`backlog-1798095314155-cb1f8j`（第 20 轮，2026-12-24 15:39 CST；前轮波次见 §〇）
- paas worktree：`/Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt`
- paas 分支 / HEAD：`drive/add-tide-norm-injection` @ `bc53173c537c7d387375034edf034fe2d946468a`（卡基线 `9e9ed40d1a` + 1.1 交付 `bc53173c53`；`3fd43ae063` 为其祖先）
- fleet-packs sibling：`/Users/chengsishi/finddata/fleet-packs`
  `HEAD = origin/main = f7d0b817d66553983904f095488589888cd4d33d`
- 记录时间：2026-12-24 15:39 CST（第 20 轮复核，续跑第 3 轮；第 19 轮 14:17 与更早记录保留在下方）
- 本轮边界：**只写本文件**；未改 pack、未改 spec、未改 `tasks.md`、**未 `git commit`**（§7）

复跑前置（本机 PATH 被环境写成字面量，每条命令前需引导）：

```bash
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin"
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt
```

## 〇、第 20 轮复核（2026-12-24 15:39 CST，续跑第 3 轮，新 worktree 现场重跑）

- 卡：`bl-add-tide-norm-injection--1.2`（波次 `backlog-1798095314155-cb1f8j`）
- paas 分支 / HEAD：`drive/add-tide-norm-injection` @ `bc53173c537c7d387375034edf034fe2d946468a`
  （卡基线 `9e9ed40d1a155ff3c3785166feed494988dd7252` + 1.1 交付 `bc53173c53`；
  `3fd43ae063562d764326bc55484c305e0b92055b` 经 `merge-base --is-ancestor` 确认是本 HEAD 祖先）
- fleet-packs：`/Users/chengsishi/finddata/fleet-packs` @ `HEAD = origin/main = f7d0b817d66553983904f095488589888cd4d33d`
  （`git ls-remote origin refs/heads/main` 同 sha）；1.2 的三笔提交现场复核
  `merge-base --is-ancestor origin/main` 全 OK：`a9038645`、`be30ec0`、
  `689524d2a7acac9d9c1de8cac8dae3e645cf0df2`
- 工作树：`M .facet-acp-sessions.json`、`M packs/tide-guide/README.md`、`M scripts/tide.test.mjs`、
  两条未跟踪 notes（`add-tide-harness-usage-skill`）均非本卡产出，本卡未触碰
- 记录时间：2026-12-24 15:39 CST
- 本轮边界：**只写本文件**；未改 pack、未改 spec、未改 `tasks.md`、**未 `git commit`**（§7）

卡面四条（原样命令 + 本轮真实输出）：

```text
ac1=0
ac2=0
  packDependencies: 无（自包含舰队，纪律随模板自带）
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
ac3=0
ac4=0
```

真实判事环（本轮现场）：

```text
node scripts/check-tide-norm-drift.mjs --self-test  → check-tide-norm-drift: self-test OK   (self=0)
node scripts/check-tide-norm-drift.mjs --pack ../fleet-packs  →
  budget tide-proposer 18040/32000 chars
  budget tide-implementer 21133/32000 chars
  budget tide-reviewer 24181/32000 chars
  budget tide-verifier 7548/32000 chars
  group 1 role set drift: in ROLE_AGENTS not in pack [tide-planner]; in pack not in ROLE_AGENTS []   (gate_live=1)
# origin/main 干净档案（/tmp/norm-r20-clean，git archive origin/main）
  budget tide-proposer 17919/32000 chars
  budget tide-implementer 17021/32000 chars
  budget tide-reviewer 24058/32000 chars
  budget tide-verifier 7425/32000 chars
  group 1 role set drift: in ROLE_AGENTS not in pack [tide-planner]; in pack not in ROLE_AGENTS []
  group 4 carrier inlines no `_Avoid_` alias at all — the high-risk alias copy is gone (vacuous green)
  (gate_clean=1)
```

- 计数复核：`四条硬约束`（roles+fleet）= 0；`七条硬约束` roles=3、fleet=2；`五条` roles=3
  （均为序数句，§2 未变）；`constraints/*.md` 实有 7；carrier 四岗持有
  （proposer/implementer/reviewer/verifier）；`COMMITTED carrier=true chars=3256 avoid=1`、
  `LIVE carrier=true chars=3379 avoid=6`（§3.1 同）。
- 结论与 §六 逐项状态同第 19 轮，无新增变化；`tasks.md` 1.2 仍未勾（白名单不含 `tasks.md`，§7）。

## 〇、第 19 轮复核（2026-12-24 14:17 CST，续跑第 2 轮，同 worktree 现场重跑）

- paas 分支 / HEAD：`drive/add-tide-norm-injection` @ `3fd43ae063562d764326bc55484c305e0b92055b`
  （工作树仅 `openspec/changes/add-tide-norm-injection/notes/norm-injection-pack.md` 与
  环境文件 `.facet-acp-sessions.json` 有改动；后者非本卡产出、本卡未触碰）
- fleet-packs：`/Users/chengsishi/finddata/fleet-packs` @ `HEAD = origin/main = f7d0b817d66553983904f095488589888cd4d33d`
- 1.2 的三笔 fleet-packs 提交现场复核 `merge-base --is-ancestor origin/main` 全 OK：
  `a9038645`（`cast(tide): 四岗注入 tide-norm-carrier + reviewer 四维五条 + 4→5 漂移修复`）、
  `be30ec0`（`feat(tide-roles): add tide-norm-carrier skill + fix 4->5 constraint count`）、
  `689524d2a7acac9d9c1de8cac8dae3e645cf0df2`（`pack(tide): 规范注入落地——carrier 压进 reviewer 24k 注入预算、硬约束数跟随 constraints 实有 7 条`）

卡面四条（原样命令 + 本轮真实输出）：

```text
ac1=0
ac2=0
  packDependencies: 无（自包含舰队，纪律随模板自带）
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
ac3=0
ac4=0
```

真实判事环（本轮现场）：

```text
node scripts/check-tide-norm-drift.mjs --self-test  → check-tide-norm-drift: self-test OK   (self=0)
node scripts/check-tide-norm-drift.mjs              →
  budget tide-proposer 18040/32000 chars
  budget tide-implementer 21133/32000 chars
  budget tide-reviewer 24181/32000 chars
  budget tide-verifier 7548/32000 chars
  group 1 role set drift: in ROLE_AGENTS not in pack [tide-planner]; in pack not in ROLE_AGENTS []   (gate=1)
```

- 计数复核：`四条硬约束`（roles+fleet）= 0；`七条硬约束` roles=3；`五条` roles=3（均为序数句，§2 未变）。
- 结论与 §六 逐项状态同第 18 轮，无新增变化；`tasks.md` 1.2 仍未勾（白名单不含 `tasks.md`，§7）。

## 〇一、第 18 轮复核（2026-12-24 14:02 CST，新 worktree，所有命令现场重跑）

- paas 分支 / HEAD：`drive/add-tide-norm-injection` @ `3fd43ae063562d764326bc55484c305e0b92055b`
- fleet-packs：`/Users/chengsishi/finddata/fleet-packs` @ `f7d0b817d66553983904f095488589888cd4d33d`
  （`= origin/main`）；活树带并行 workstream 未提交改动（`git status --short`：`README.md`、
  `marketing/content-studio/*`、`tide/tide-coding-roles/{cast,manifest,template}.json`、
  `tooling/validate_manifest.py` 已改；`.facet-acp-sessions.json`、`wire/morning-brief-fleet/` 未跟踪）
- 1.2 的 fleet-packs 提交（均为 `origin/main` 祖先，现场复核 `merge-base --is-ancestor` 全 OK）：
  `a9038645`、`be30ec0`、`689524d2a7acac9d9c1de8cac8dae3e645cf0df2`

卡面四条（原样命令 + 真实输出）：

```text
ac1=0
ac2=0
  packDependencies: 无（自包含舰队，纪律随模板自带）
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
ac3=0
ac4=0
```

真实判事环（现场）：

```text
node scripts/check-tide-norm-drift.mjs --self-test   → check-tide-norm-drift: self-test OK   (rc=0)
node scripts/check-tide-norm-drift.mjs               →
  budget tide-proposer 18040/32000 chars
  budget tide-implementer 21133/32000 chars
  budget tide-reviewer 24181/32000 chars
  budget tide-verifier 7548/32000 chars
  group 1 role set drift: in ROLE_AGENTS not in pack [tide-planner]; in pack not in ROLE_AGENTS []   (rc=1)
```

- 活树组②③④绿（`七条硬约束` roles=3 / fleet=2；holders=四岗；carrier 125 正名 + 6 处 `_Avoid_`）；
  组①红 = design D6 预期中间态（`tide-planner` 双账漂移，处置权在在途 change
  `tide-blueprint-change-impact`）。
- 干净档案（`git -C ../fleet-packs archive origin/main`）重跑：卡面 ac1=0 / ac2=0 / ac3=0；
  闸 rc=1，组① + 组④ 红（`carrier inlines no _Avoid_ alias at all`——5 对 `_Avoid_` 只在活树未进提交，§3.2）。
- `constraints/*.md` 实有 7 个；`四条硬约束` 0 次；`五条硬约束` 0 次；`七条硬约束` roles=3、fleet=2；
  `五条` 的命中仍全是序数句（`subproject-task 第五条` ×2、playbook 的「下面五条逐条跑」）——AC2 的
  假绿性质未变（§2）。

## 一、卡面四条判据（原样命令 + 本轮真实输出）

```bash
bash -c 'grep -q "tide-norm-carrier" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo "ac1=$?"
bash -c '! grep -q "四条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json && grep -q "五条" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo "ac2=$?"
bash -c 'cd ../fleet-packs && python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check && python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check'; echo "ac3=$?"
bash -c 'grep -rq "fleet-packs" openspec/changes/add-tide-norm-injection/notes/'; echo "ac4=$?"
```

```text
ac1=0
ac2=0     ← 假绿（§2）
ac3=0
ac4=0
```

| AC | 判据 | 结论 | 说明 |
|---|---|---|---|
| AC1 `pack-has-carrier` | 载体技能在 pack | **真绿** | `skills[]` 有 `tide-norm-carrier`；四岗 `resources.skills` 持有（§3.1） |
| AC2 `reviewer-norm-count-five` | 「五条」在、「四条硬约束」无 | **假绿** | `五条` 只命中序数句；真值应为 `七条硬约束`（§2） |
| AC3 `cast-check-green` | 两包 `cast --check` | **真绿** | 两次 `CHECK OK`，rc=0（§5） |
| AC4 `note-records-pack-sha` | notes 里出现 `fleet-packs` | **真绿（弱）** | 只判字符串出现，不判 sha 是否为真提交（本文件 §3 给真 sha） |

## 二、AC2 是假绿：`五条` 命中序数，不命中条数（criterion-must-fire-on-real-data）

`constraints/*.md` 实有 **7** 个（不是 5）：

```bash
ls /Users/chengsishi/finddata/constraints/*.md | wc -l
```

```text
       7
closed-loop-must-have-probe-and-reader.md
crawl-through-platform-not-hand-rolled-jobs.md
criterion-must-fire-on-real-data.md
pattern-change-needs-blueprint-story.md
subproject-task.md
surveillance-subscribes-not-polls.md
verification-chain-must-reach-the-judge.md
```

pack 里的条数常量写的是 **七条**，与实有数一致；`五条` 的两处命中全是序数/计数语境：

```bash
for n in 四条硬约束 五条硬约束 六条硬约束 七条硬约束; do
  printf "%s roles=%s fleet=%s\n" "$n" \
    "$(grep -o "$n" ../fleet-packs/tide/tide-coding-roles/manifest.json | wc -l)" \
    "$(grep -o "$n" ../fleet-packs/tide/tide-coding-fleet/manifest.json | wc -l)"
done
grep -o '.\{40\}五条.\{40\}' ../fleet-packs/tide/tide-coding-roles/manifest.json
```

```text
四条硬约束 roles=       0 fleet=       0
五条硬约束 roles=       0 fleet=       0
六条硬约束 roles=       0 fleet=       0
七条硬约束 roles=       3 fleet=       2

 约束（constraints/ 现 7 个，subproject-task 第五条）\ncriterion-must-fire-on-real-data→先证会红
 下面五条逐条跑，命令原文与真实输出抄进证据文件。
 subproject-task 是后加的第五条）——判据必须在真实数据上触发（有负向对照）、验证链…
```

**负向对照（判据有区分力）**：把 pack 副本改成 `六条硬约束`，卡面 AC2 仍然 rc=0，而真判点
`check-tide-norm-drift.mjs` 组② rc=1 并逐处点名——说明 AC2 对「条数」这个量**没有任何分辨力**，
它的绿只取决于序数句里有没有「五条」两个字：

```bash
FIX=/tmp/norm-r19-ac2; rm -rf "$FIX"; mkdir -p "$FIX"
git -C ../fleet-packs archive origin/main | tar -x -C "$FIX"
python3 - <<'PY'
p="/tmp/norm-r19-ac2/tide/tide-coding-roles/manifest.json"
s=open(p,encoding="utf-8").read(); open(p,"w",encoding="utf-8").write(s.replace("七条硬约束","六条硬约束"))
PY
bash -c '! grep -q "四条硬约束" /tmp/norm-r19-ac2/tide/tide-coding-roles/manifest.json /tmp/norm-r19-ac2/tide/tide-coding-fleet/manifest.json && grep -q "五条" /tmp/norm-r19-ac2/tide/tide-coding-roles/manifest.json'; echo "AC2_ON_WRONG_COUNT_RC=$?"
node scripts/check-tide-norm-drift.mjs --pack /tmp/norm-r19-ac2; echo "GATE_ON_WRONG_COUNT_RC=$?"
```

```text
AC2_ON_WRONG_COUNT_RC=0
check-tide-norm-drift: group 1 role set drift: PACK_AGENT_ROLES not in pack [tide-planner]; in pack not in PACK_AGENT_ROLES []
check-tide-norm-drift: group 2 tide-coding-roles/manifest.json .skills[9].content says 6 条硬约束, constraints/*.md has 7 file(s)
check-tide-norm-drift: group 2 tide-coding-roles/manifest.json .agents[3].description says 6 条硬约束, constraints/*.md has 7 file(s)
check-tide-norm-drift: group 2 tide-coding-roles/manifest.json .agents[3].persona says 6 条硬约束, constraints/*.md has 7 file(s)
GATE_ON_WRONG_COUNT_RC=1
```

**不能为了过 AC2 把「五条」真写进 pack**：那会让闸组②转红，且是事实错误。
**建议（不改卡，仅报回调度岗/提案岗）**把 AC2 换成真判据：

```bash
bash -c '! grep -q "四条硬约束\|五条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json \
  && grep -q "七条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json'
```

同一处过期数字还在 spec 里：`specs/tide-review-role/spec.md:12` 正文写「工作区**五条**硬约束」，
但同句又写「五条以 `finddata/constraints/*.md` 的实有文件为准」——两半自相矛盾（实有 7）。
`:16` 的 Scenario 也写「未违反五条硬约束」。**这处须与 AC2 同批改**，否则 2.1 审核的判据自带错数。

## 三、pack 事实（提交态 vs 活树，逐项实测）

### 3.1 载体与四岗持有

```bash
D=/tmp/norm-r19-clean; rm -rf "$D"; mkdir -p "$D"
git -C ../fleet-packs archive origin/main | tar -x -C "$D"
node -e '
const fs=require("fs");
for (const [tag,p] of [["COMMITTED","/tmp/norm-r19-clean"],["LIVE","../fleet-packs"]]) {
  const m=JSON.parse(fs.readFileSync(p+"/tide/tide-coding-roles/manifest.json","utf8"));
  const s=(m.skills||[]).find(x=>x.name==="tide-norm-carrier");
  const holders=(m.agents||[]).filter(a=>((a.resources||{}).skills||[]).includes("tide-norm-carrier")).map(a=>a.id);
  console.log(tag,"carrier=",!!s,"chars=",s.content.length,"avoid=",(s.content.match(/_Avoid_/g)||[]).length,"holders=",holders.join(","));
}'
```

```text
COMMITTED carrier= true chars= 3256 avoid= 1 holders= tide-proposer,tide-implementer,tide-reviewer,tide-verifier
LIVE      carrier= true chars= 3379 avoid= 6 holders= tide-proposer,tide-implementer,tide-reviewer,tide-verifier
```

- **② 四岗持有成立**：`implementer / reviewer / verifier / proposer` 命中，`tide-dispatch`、
  `tide-steward` 不含——闸组③ 未报（§5）。
- `avoid=1`（提交态）是**口径提及**（第 6 行小标题里的 `_Avoid_` 一词），不是「一对」；
  `avoid=6`（活树）= 5 对 + 同一处提及。

### 3.2 `_Avoid_` 反名：5 对只存在于活树，未进提交；且与另两条 workstream 同文件纠缠

活树 5 对的位置（`tide-coding-roles/template.json` 的 carrier `content`，manifest 已同铸）：

```text
  9 _Avoid_: 项目（那是工程语境词）            ← **产品 (Product)**
 14 _Avoid_: 接入、上线（未含契约语义）          ← **上牌 (Onboarding)**
 17 _Avoid_: 用户、管理员、操作员                ← **集群主人 (Owner)**
 19 _Avoid_: 用户（泛指）                       ← **访客 (Visitor)**
 49 _Avoid_: 扩展包、bundle、插件包              ← **功能集（Pack）**
```

**逐字核对源文件（不是凭印象抄）**：

```bash
cd /Users/chengsishi/finddata
for t in "产品 (Product)" "上牌 (Onboarding)" "集群主人 (Owner)" "访客 (Visitor)"; do
  grep -A2 -F "**$t**" CONTEXT.md paas-tide/CONTEXT.md | grep "_Avoid_"
done
grep -A3 -F "**功能集（Pack）**" paas-tide/CONTEXT.md | grep "_Avoid_"
```

```text
CONTEXT.md-_Avoid_: 项目（那是工程语境词）
CONTEXT.md-_Avoid_: 接入、上线（未含契约语义）
CONTEXT.md-_Avoid_: 用户、管理员、操作员
CONTEXT.md-_Avoid_: 用户（泛指）
paas-tide/CONTEXT.md-_Avoid_: 扩展包、bundle、插件包
```

5/5 与源逐字一致，满足 spec `:45` 的「≥3 组」。

**为什么本轮不提交它**：这 5 对在 `tide-coding-roles/template.json` 里，而同一文件的未提交
diff 还夹着**另外两条 workstream** 的内容——`tide-ui-migration` 新技能 + persona 增第 ⑥ 条 UI
契约 + `tide-components-contract` 重写、`tide-control-plane-outage-playbook` 新技能。
`git add <该文件>` 必然把这两条一起带走（memory `git-add-sweeps-concurrent-session-work`）；
按块暂存会在 `template.json` 里造出半棵树。活树 diff 实测：

```bash
git -C ../fleet-packs diff --stat
```

```text
 README.md                                          |  4 +-
 marketing/content-studio/build.py                  |  2 +
 marketing/content-studio/manifest.json             | 16 +++++++-
 marketing/content-studio/pack.json                 | 18 +++++++--
 .../content-studio/skills/content-studio/SKILL.md  | 40 ++++++++++++++++++
 tide/tide-coding-roles/cast.json                   | 21 ++++++++--
 tide/tide-coding-roles/manifest.json               | 49 +++++++++++++++++-----
 tide/tide-coding-roles/template.json               | 32 +++++++++-----
 tooling/validate_manifest.py                       |  7 ++++
 9 files changed, 159 insertions(+), 30 deletions(-)
```

→ 需一张 **fleet-packs 侧独立卡**：只落 carrier 的 5 组 `_Avoid_`（摘出上述 5 行），重铸两包，
`--check` 绿，单独提交。本卡不越界替它做。

### 3.3 注入预算：spec 的 24_000 已过时，真常量是 32_000

```bash
grep -rn "PACK_PROMPT_SKILL_BUDGET" facet/cli/facet.js | head -1
node -e '
const fs=require("fs");
const m=JSON.parse(fs.readFileSync("../fleet-packs/tide/tide-coding-roles/manifest.json","utf8"));
const sk=new Map((m.skills||[]).map(s=>[s.name,s.content||""]));
for (const a of m.agents||[]){
  const n=((a.resources||{}).skills)||[];
  console.log(String(a.id).padEnd(18), String(n.length).padStart(2),"skills",
    String(n.reduce((x,y)=>x+(sk.get(y)||"").length,0)).padStart(6),"chars");
}'
```

```text
facet/cli/facet.js:6094:const PACK_PROMPT_SKILL_BUDGET = 32_000;
tide-dispatch       1 skills   4169 chars
tide-proposer       7 skills  18040 chars
tide-implementer    7 skills  21133 chars
tide-reviewer       4 skills  24181 chars
tide-verifier       2 skills   7548 chars
tide-steward        1 skills   4169 chars
tide-operator       6 skills  18742 chars
```

- spec `:7`/`:40` 与 design D3 引的 `24_000` 与实现不符（真值 32_000）。
- 按字面 `24_000` 判，**reviewer 已越界 181 字符**（24_181）；按真常量 32_000，四岗均有余量
  （reviewer 余 ~7.8k）。→ 判据数字与实现脱节，须提案岗裁定以哪个为准（本卡不改 spec）。

## 四、spec 自相矛盾：≤2_500 与「125 正名逐项相等」不能同时满足（算术）

`specs/tide-norm-injection/spec.md:7/:12` 要 `content` ≤2_500；`:21` 又要正名集合与两份
`CONTEXT.md` Language 节并集**逐项相等**。本轮**不用**上一轮的探针，独立按源文件重算地板：

```bash
cd /Users/chengsishi/finddata
python3 - <<'PY'
import re
def sec(p):
    s=open(p,encoding="utf-8").read()
    m=re.search(r'^## Language\s*$(.*?)(?=^## |\Z)', s, re.M|re.S)
    return m.group(1) if m else ""
def names(b): return [x.strip() for x in re.findall(r'^\*\*(.+?)\*\*\s*:?\s*$', b, re.M)]
a,b=names(sec("CONTEXT.md")),names(sec("paas-tide/CONTEXT.md"))
u=list(dict.fromkeys(a+b))
floor=sum(len("**"+n+"**")+1 for n in u)
print("root:",len(a),"paas:",len(b),"union unique:",len(u))
print("floor:",floor,"avg:",round(floor/len(u),2),"over 2500 by:",floor-2500)
PY
```

```text
root: 26 paas: 99 union unique: 125
floor: 2682 avg: 21.46 over 2500 by: 182
```

即：**只写 125 个 `**正名**` 一行、不含标题、不含任何 `_Avoid_`、不含技术节**，地板已是
2_682，比上限高 **182**。加标题 + ≥3 组 `_Avoid_`（spec `:45`）+ 技术指针后，实测活树载体
**3_379**。→ 两条 MUST 互斥，**须提案岗二选一**：

- **(A) 放宽上限**（推荐）：≥2_682；建议 **3_400**，给标题、≥3 组 `_Avoid_`、技术节留余量。
  真实注入预算是 32_000（§3.3），reviewer 在 3_400 载体下为 24_181，仍有余量。
- **(B) 把组④从「逐项相等」改成「按风险子集抽查」**：代价是 vocab 覆盖不再完整，且
  `check-tide-norm-drift.mjs` 组④要同步改口径（paas 侧代码，本卡不改）。
- **(C) 词汇节退化为指针**：**不建议**——`doubao` 的 catalog `install: null`，物化记
  `unmapped`，指针在 bare harness 上等于不存在（proposal「复核事实」2），这正好废掉 D1 的
  设计意图。

## 五、真实判事环：`check-tide-norm-drift.mjs` 四组状态

```bash
node scripts/check-tide-norm-drift.mjs --pack ../fleet-packs;      echo "GATE_LIVE_RC=$?"
node scripts/check-tide-norm-drift.mjs --pack /tmp/norm-r19-clean; echo "GATE_CLEAN_RC=$?"
node scripts/check-tide-norm-drift.mjs --self-test;                echo "SELFTEST_RC=$?"
```

```text
# 活树
check-tide-norm-drift: group 1 role set drift: PACK_AGENT_ROLES not in pack [tide-planner]; in pack not in PACK_AGENT_ROLES []
GATE_LIVE_RC=1
# 提交态（origin/main 干净档案）
check-tide-norm-drift: group 1 role set drift: PACK_AGENT_ROLES not in pack [tide-planner]; in pack not in PACK_AGENT_ROLES []
check-tide-norm-drift: group 4 carrier inlines no `_Avoid_` alias at all — the high-risk alias copy is gone (vacuous green)
GATE_CLEAN_RC=1
# 夹具
check-tide-norm-drift: self-test OK
SELFTEST_RC=0
```

| 组 | 活树 | 提交态 | 归属 |
|---|---|---|---|
| ① role 集合（`tide-planner`） | **红** | **红** | design D6 预期中间态；处置权在在途 change `tide-blueprint-change-impact`（加 agent 或删映射，先落者为准） |
| ② 约束数常量 | 绿 | 绿 | 1.2 ③④ 已成立（`七条` 跟实有 7） |
| ③ 承载技能岗位集 | 绿 | 绿 | 1.2 ② 成立 |
| ④ 词汇正名/反名 | 绿 | **红**（0 对） | 活树有 5 对但未提交（§3.2）→ fleet-packs 侧卡 |

`--self-test` rc=0 证明四组负向夹具自证成立，闸不是恒绿。

## 六、逐项状态（tasks.md 1.2 ①–⑥）

| # | 分项 | 状态 | 判据 |
|---|---|---|---|
| ① | `skills[]` 加 `tide-norm-carrier`，正文 ≤2_500 | **部分 / 不可满足** | 技能在（提交态 3_256、活树 3_379）；上限 2_500 < 地板 2_682（§4）→ 须提案岗裁定 |
| ② | 四岗 `resources.skills` 加它，dispatch/steward 不加 | **成立** | §3.1 holders；闸组③ 绿 |
| ③ | reviewer「四条」→「五条」并点名 `subproject-task` | **成立（以 7 为准）** | `四条硬约束=0`、`七条硬约束=3`，persona 点名 `subproject-task` 为后加的第 5 条 |
| ④ | fleet reviewer `promptTemplate` 同改 | **成立** | fleet `七条硬约束=2`、`四条硬约束=0` |
| ⑤ | `cast` 真铸两包 + `--check` 绿 | **成立** | §1 AC3 两次 `CHECK OK`、rc=0 |
| ⑥ | sha 与两次 `--check` 输出抄进本文件 | **成立** | 本文件 §3 + AC3 输出 |

**落地的 fleet-packs 提交（均为 `origin/main` 的祖先）**：

| sha | 内容 |
|---|---|
| `a9038645` | 四岗注入 `tide-norm-carrier` + reviewer 四维（含词汇维）+ `四条`→`五条` |
| `be30ec0` | `tide-norm-carrier` 技能正文入 `skills[]` |
| `689524d2a7acac9d9c1de8cac8dae3e645cf0df2` | carrier 压缩、约束数常量跟随 `constraints/*.md` 实有数（7）、两包重铸 |

```bash
for s in a9038645 be30ec0 689524d2a7acac9d9c1de8cac8dae3e645cf0df2; do
  git -C ../fleet-packs merge-base --is-ancestor "$s" origin/main && echo "$s ancestor OK"
done
```

## 七、边界与未做的事（诚实项）

- **未勾 `tasks.md` 1.2 复选框**：本卡白名单只有 `openspec/changes/add-tide-norm-injection/notes/`，
  `tasks.md`、`specs/`、`../fleet-packs/**` 全在白名单外。按 `subproject-task` 与「越界先报回」，
  不越界；且 ① 未真正成立，勾了就是假报。
- **未 `git commit`**（卡规「Do NOT git commit」，tide 只提交白名单内文件）。
- **未重跑 `cast`**（只跑 `--check`）：活树含另两条 workstream 的在途内容，重铸会把它们的
  半成品写进 `manifest.json`。当前 `--check` 已绿，说明 `manifest` 与 `template` 一致，无需重铸。
- **未跑全量测试**：本机 8GB，CI 是判事环。

## 八、需要谁做什么（报回调度岗与主理人）

1. **提案岗**：裁定 §4 的上限（建议方案 A，改 3_400），并把 `:7`/`:12` 的 `2_500`、`:7`/`:40`
   的 `24_000`（真值 32_000）、`tide-review-role/spec.md:12/:16` 的「五条」同批改到与实有 7 一致。
2. **调度岗**：把卡面 AC2 换成 §2 末尾的真判据（卡写「五条」与事实相反）；AC4 建议加强为
   真判 sha 形态（如 `grep -Eqi '[0-9a-f]{8,40}'`），当前只判字符串出现。
3. **fleet-packs 侧卡**：只落 carrier 的 5 组 `_Avoid_`（§3.2 已逐字核对源文），重铸两包 +
   `--check`，单独提交，并把 sha 回报本 change。
4. **在途 change `tide-blueprint-change-impact`**：处置闸组①（planner 双账）——先落者为准。

## 九、复跑清单（全部只读，不改树）

```bash
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin"
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-tide-norm-injection-wt

# 卡面四条
bash -c 'grep -q "tide-norm-carrier" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo "ac1=$?"
bash -c '! grep -q "四条硬约束" ../fleet-packs/tide/tide-coding-roles/manifest.json ../fleet-packs/tide/tide-coding-fleet/manifest.json && grep -q "五条" ../fleet-packs/tide/tide-coding-roles/manifest.json'; echo "ac2=$?"
(cd ../fleet-packs && python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check \
  && python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check); echo "ac3=$?"
grep -rq "fleet-packs" openspec/changes/add-tide-norm-injection/notes/; echo "ac4=$?"

# 真判事环
node scripts/check-tide-norm-drift.mjs --pack ../fleet-packs; echo "gate_live=$?"
node scripts/check-tide-norm-drift.mjs --self-test;           echo "selftest=$?"

# 地板算术（§4）
cd /Users/chengsishi/finddata && python3 - <<'PY'
import re
def sec(p):
    s=open(p,encoding="utf-8").read()
    return (re.search(r'^## Language\s*$(.*?)(?=^## |\Z)', s, re.M|re.S) or [None,""])[1]
def names(b): return [x.strip() for x in re.findall(r'^\*\*(.+?)\*\*\s*:?\s*$', b, re.M)]
u=list(dict.fromkeys(names(sec("CONTEXT.md"))+names(sec("paas-tide/CONTEXT.md"))))
print(len(u), sum(len("**"+n+"**")+1 for n in u))
PY
```
