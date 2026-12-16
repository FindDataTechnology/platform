# 真数据负向对照与 Scenario 判点证据 — gate-snapshot-pin-discipline 3.1

- 任务卡：`bl-gate-snapshot-pin-discipline--3.1`（verify）
- 判据来源：`tasks.yaml:87-93`（`real-data-negative-control-recorded` / `openspec-valid-after-implementation`）
- Scenario 来源：`specs/tide-gate-snapshot-pin/spec.md:31-87`（3 Requirement / 7 Scenario）
- 工作区：`/Users/chengsishi/finddata/paas-tide-drive-gate-snapshot--wt`
- 日期：2026-12-13（证据针对 2026-12-12 实测 shas）

## 0. OpenSpec 根与二进制（先认根）

```
$ command -v openspec
/opt/homebrew/bin/openspec

$ openspec context --json
{
  "root": {
    "path": "/Users/chengsishi/finddata/paas-tide-drive-gate-snapshot--wt",
    "source": "nearest",
    "role": "openspec_root"
  },
  "members": [],
  "status": []
}
```

## 1. CI（固定动作，原样命令 + 原样输出）

```
$ gh run list --repo FindDataTechnology/platform --commit 34ce537d41881121fb05a40ee215cf1aa13a0efb --limit 5 --json headSha,conclusion,status,databaseId
[]
```

结论：基线 `34ce537d4` 在公开仓 `FindDataTechnology/platform` **no-run**（不是绿，也不是 fail/pending）。
按验证岗完成判据，本 change 不得记为完成；以下 acceptance 证据只证明卡片判点，不冒充基线 CI 绿。

钉住的快照提交自身的公开 CI（附加取证，不能替代基线 CI）：

```
$ gh run list --repo FindDataTechnology/platform --commit e294591eb8865fa440fa1e52aea22d117a08e4fc --limit 5 --json headSha,conclusion,status,databaseId
[{"conclusion":"success","databaseId":48960575535,"headSha":"e294591eb8865fa440fa1e52aea22d117a08e4fc","status":"completed"},{"conclusion":"success","databaseId":48960575591,"headSha":"e294591eb8865fa440fa1e52aea22d117a08e4fc","status":"completed"},{"conclusion":"failure","databaseId":48960575538,"headSha":"e294591eb8865fa440fa1e52aea22d117a08e4fc","status":"completed"}]
```

## 2. 真数据三臂：祖先查询（真实 git 对象）

```
$ git merge-base --is-ancestor d764789bf 2440f93fa; printf 'rc(D=2440f93fa ancestor of J=d764789bf, forward arm)=%s\n' "$?"
rc(D=2440f93fa ancestor of J=d764789bf, forward arm)=1

$ git merge-base --is-ancestor 2440f93fa d764789bf; printf 'rc(B=2440f93fa ancestor of J=d764789bf, base_of arm)=%s\n' "$?"
rc(B=2440f93fa ancestor of J=d764789bf, base_of arm)=0

$ git merge-base --is-ancestor 2440f93fa 2440f93fa; printf 'rc(equal arm)=%s\n' "$?"
rc(equal arm)=0

$ git merge-base --is-ancestor b40ebe6ff 2440f93fa; printf 'rc(b40ebe6ff ancestor of 2440f93fa, covers arm)=%s\n' "$?"
rc(b40ebe6ff ancestor of 2440f93fa, covers arm)=0

$ git cat-file -t e294591eb
commit
$ git log -1 --format='%H%n%s' e294591eb
e294591eb8865fa440fa1e52aea22d117a08e4fc
snapshot: paas gitee/main 2440f93fa

$ gh api repos/FindDataTechnology/platform/commits/e294591eb --jq .commit.message
snapshot: paas gitee/main 2440f93fa
```

判读：`J=d764789bf`、`B=2440f93fa` → `base_of`（拒绝）；`J=B` → `equal`；`J=b40ebe6ff` → `covers`。

## 3. 负向对照：真 regate 拒绝（dry-run，无写账）

```
$ node scripts/tide-regate.mjs bl-gate-snapshot-pin-discipline--3.1 --merged d764789bf --ci-snapshot e294591eb --dry-run --db /Users/chengsishi/.facet/tide.db --role verifier 2>&1; printf 'exit=%s\n' "$?"
--ci-snapshot e294591eb8865fa440fa1e52aea22d117a08e4fc: snapshot does not cover the judged commit — refusing (relation=base_of)
  judged d764789bf · snapshot base 2440f93fa
  snapshot base 2440f93fa is an ancestor of judged d764789bf (B ≤ J): the green covers an older tree, not the judged commit
  remedy: merge the collection into main first and cut a NEW snapshot (J ≤ B), or pass --ci-snapshot-base <sha> of a tree that contains the judged commit
exit=2
```

这条命中 `spec.md:31-37` 的 THEN：退出码 2、同时点名 `d764789bf` 与 `2440f93fa`；dry-run 下未写 `task.gate`、未结算。

## 4. Scripted Scenario 判点（真实脚本 / 真 sqlite 夹具 / 真 git 对象）

### 4.1 regate 端到端（`scripts/test-tide-regate-snapshot-pin.mjs`，6/6）

```
$ node --test scripts/test-tide-regate-snapshot-pin.mjs
✔ base_of: older snapshot base is refused with exit 2, both shas named, no task.gate event (363.212625ms)
✔ covers: proven containment writes snapshotPin {snapshotSha,snapshotBaseSha,judgedSha,relation} into ci evidence (1237.123583ms)
✔ equal: snapshot base == judged commit is adopted with relation equal (3734.107ms)
✔ unproven: an unreadable snapshot subject refuses (exit 2) and points at --ci-snapshot-base (424.651625ms)
✔ --ci-snapshot-base without --ci-snapshot is refused, not silently ignored (105.053167ms)
✔ settle-collected forwards --ci-snapshot-base to every regate it launches (18.7045ms)
ℹ tests 6
ℹ suites 0
ℹ pass 6
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 6011.878417
```

对拍：`test-tide-regate-snapshot-pin.mjs:106-119` → Scenario「快照只覆盖更旧的树时拒绝」；`:124-143` → Scenario「快照是收集提交的后代」+「绿在事件里可复现」（真 sqlite 事件四字段 `snapshotPin`）；`:148-161` → Scenario「快照与被判提交相等」；`:166-183` → 基线不可读时 unproven/refuse。

### 4.2 纯判据与 dispatch 回退（`server/tide-snapshot-pin.test.js` + `server/tide-gate-probes.test.js`，41/41）

```
$ node --test server/tide-snapshot-pin.test.js server/tide-gate-probes.test.js
✔ fallback: a PROVEN branch point (base ≤ judged) lets the pushed-base green pass, labelled branch_point (1.419ms)
✔ fallback: no run on the primary AND none on the pushed base → unknown, never green (0.215625ms)
✔ fallback: a FAIL on the pushed base is a fail — the bridge judges, not wishes (0.166208ms)
✔ BUG-CLASS: the primary commit CANNOT RESOLVE on the mirror → still falls back (the worktree-HEAD case) (0.209208ms)
✔ branch point REFUSED: parallel rewrite (unrelated) → unknown names BOTH shas, the green run is never adopted (0.582208ms)
✔ branch point UNPROVEN: no ancestor oracle (no repo) → unknown names both shas, never pass (0.158542ms)
✔ fallback: a still-running pushed-base run stays unknown but keeps the branch_point label (0.170208ms)
✔ fallback: a direct run on the pushed base (no snapshot map) is labelled branch_point without a snapshotPin (0.169167ms)
✔ no fallback supplied: a missing run stays unknown (old behavior preserved) (0.196791ms)
✔ archived fallback: ambiguous active-face validate falls back to --archived and passes (0.906083ms)
✔ relation vocabulary is exactly the five labels, covering ones are equal|covers (0.932667ms)
✔ equal: identical sha — no oracle needed, may pass (0.235708ms)
✔ equal: short snapshot sha vs full judged sha — oracle proves both directions (0.115334ms)
✔ covers: J is an ancestor of B — may pass (0.0695ms)
✔ base_of: B is an ancestor of J (the measured 2026-12-12 shape) — must NOT pass (0.113083ms)
✔ unrelated: neither is an ancestor — must NOT pass (0.064083ms)
✔ unproven: missing sha (either side) or non-hex (0.0955ms)
✔ unproven: oracle returns null (object missing / git failed) — never guessed (0.065833ms)
✔ unproven: oracle throws is treated as unanswerable, not false (0.453333ms)
✔ unproven: no oracle at all (0.154625ms)
✔ real git: snapshot base is an ancestor of HEAD, not the other way (negative control) (180.492333ms)
✔ real git: the measured pin (HEAD vs 2440f93fa) is base_of and must not pass (116.942542ms)
✔ real git: an older commit vs 2440f93fa is covers and may pass (54.950208ms)
✔ real git: the snapshot commit's own message parses to its base, which equals the base sha (314.642792ms)
✔ real git oracle: unreadable object answers null, not false (41.5215ms)
✔ parse: measured two-token shape (real slice message) (0.246625ms)
✔ parse: documented one-token shape (docs/opensource-release.md) (0.211416ms)
✔ parse: HEAD / non-hex / empty / non-string → null (unmappable, never invented) (0.20375ms)
✔ parse: only the subject line counts — a body mention is not a snapshot contract (0.03975ms)
✔ parse: CRLF and leading/trailing whitespace tolerated (0.057291ms)
✔ verdict: covering relations pass the run's own verdict through with the four-field pin (0.301625ms)
✔ verdict: non-covering relations NEVER yield pass, and the reason names both shas (0.124625ms)
✔ verdict: branch_point is explained as fork-point, not folded into covers (0.0625ms)
✔ verdict: covering relation but the run carries no verdict → unknown (0.063125ms)
✔ verdict: unproven reason names the missing item(s) (0.0455ms)
✔ verdict: accepts a snapshotRelation() result object and keeps its reason (0.071334ms)
✔ branch point: pushed base is an ancestor of the judged commit (0.095417ms)
✔ branch point: parallel rewrite is unrelated, and never labelled covers (0.060208ms)
✔ branch point: unknown oracle → unproven; missing sha → unproven; equal → branch_point (0.051166ms)
✔ branch point: missing input reason uses the caller's field name (baseSha), not snapshotBaseSha (0.057042ms)
✔ branch point: every outcome is labelled branch_point|unrelated|unproven — never covers (0.093708ms)
ℹ tests 41
ℹ suites 0
ℹ pass 41
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 814.897208
```

对拍：`tide-gate-probes.test.js:49-69` → Scenario「分叉点关系成立」（status=pass + `relation:"branch_point"` + 两 sha）；`:109-121` → Scenario「分叉点关系不成立」（unknown，双 sha，无 run 证据）；`tide-snapshot-pin.test.js:160-229` → 三臂真 git 判据与消息解析；`:285-321` → covering 透传 + 四字段 pin + base_of/unrelated/unproven/branch_point 禁止 pass。

## 5. 本卡 acceptance 复跑

```
$ openspec validate gate-snapshot-pin-discipline --strict
Change 'gate-snapshot-pin-discipline' is valid
```

## 6. 判定

- 本卡 acceptance 两项：`real-data-negative-control-recorded`（本文件 + §2/§3 真命令真输出）；`openspec-valid-after-implementation`（§5 rc=0）→ **PASS（with evidence）**。
- 变更完成判据：基线 `34ce537d4` 公开 CI **no-run**（§1），不满足「CI 绿 + acceptance 打到真判点」双条件 → 本轮 **不得把 change 记为完成 / merged**；解除条件：公开仓对基线（或包含该基线的后续合并提交）产出真实绿 run，并在本文件追加 run id + 结论。
- 职责边界：本轮未改 feature code、未勾 tasks.md 实施框、未提交、未合并、未动生产 tag；只写 notes/ 证据。

### 5b. 落文件后的 acceptance 复跑（file-contains + strict）

```
$ grep -n -m 10 '2440f93fa' openspec/changes/gate-snapshot-pin-discipline/notes/2026-12-12-snapshot-pin-real-data.md; printf 'grep_exit=%s\n' "$?"
47:$ git merge-base --is-ancestor d764789bf 2440f93fa; printf 'rc(D=2440f93fa ancestor of J=d764789bf, forward arm)=%s\n' "$?"
48:rc(D=2440f93fa ancestor of J=d764789bf, forward arm)=1
50:$ git merge-base --is-ancestor 2440f93fa d764789bf; printf 'rc(B=2440f93fa ancestor of J=d764789bf, base_of arm)=%s\n' "$?"
51:rc(B=2440f93fa ancestor of J=d764789bf, base_of arm)=0
53:$ git merge-base --is-ancestor 2440f93fa 2440f93fa; printf 'rc(equal arm)=%s\n' "$?"
56:$ git merge-base --is-ancestor b40ebe6ff 2440f93fa; printf 'rc(b40ebe6ff ancestor of 2440f93fa, covers arm)=%s\n' "$?"
57:rc(b40ebe6ff ancestor of 2440f93fa, covers arm)=0
63:snapshot: paas gitee/main 2440f93fa
66:snapshot: paas gitee/main 2440f93fa
69:判读：`J=d764789bf`、`B=2440f93fa` → `base_of`（拒绝）；`J=B` → `equal`；`J=b40ebe6ff` → `covers`。
grep_exit=0

$ openspec validate gate-snapshot-pin-discipline --strict; printf 'exit=%s\n' "$?"
Change 'gate-snapshot-pin-discipline' is valid
exit=0
```
