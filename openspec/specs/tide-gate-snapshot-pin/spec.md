# tide-gate-snapshot-pin Specification

## Purpose
把 tide gate 的 CI 判据从「任意一张绿过的快照」收紧为「**证明覆盖被判提交**的那一张」。三条
Requirement 分别管：钉住时的强关系必须被证明、dispatch 回退的弱关系必须标明、关系证据必须随
gate 事件落账。

方向定义（本 delta 的唯一约定）：快照基线 `B`、被判提交 `J`。

- `equal`：`B == J`
- `covers`：`J` 是 `B` 的祖先（`J ≤ B`，树 `B` 含 `J` 的改动）——只有这个关系能让快照绿成为 `J` 的判据
- `base_of`：`B` 是 `J` 的祖先（`B ≤ J`，绿的是**更旧**的树）——只配当分叉点证据，不配当覆盖
- `unrelated` / `unproven`：互不为祖先 / 读不出——判不出

## Requirements

### Requirement: CI 判据必须证明快照覆盖被判提交

gate 在采用一条远端 CI 运行作为 `ci` 判定之前 SHALL 证明：被判提交 `J` 是被判快照基线 `B` 的
祖先或相等（等价于 `git merge-base --is-ancestor <J> <B>` 返回 0）。该证明 SHALL 由真实 git
对象（或等价的祖先查询）得出，MUST NOT 由提交消息前缀命中、调用方自述或「快照更晚」的假设替代。

关系为 `equal` 或 `covers` 时，CI 绿 SHALL 可判 `pass`；关系为 `base_of`、`unrelated`、
`unproven` 时，`ci` SHALL 记 `unknown`，reason SHALL 同时点名被判 sha 与快照基线 sha，MUST NOT
记 `pass`。

`tide-regate --ci-snapshot <sha>` 在关系不是 `equal|covers` 或基线不可读时 SHALL 以退出码 2
拒绝：MUST NOT 写该任务的 `task.gate` 事件、MUST NOT 结算任务。

#### Scenario: 快照只覆盖更旧的树时拒绝

- **WHEN** 执行 `tide-regate --merged d764789bf --ci-snapshot e294591eb`（该快照首行为
  `snapshot: paas gitee/main 2440f93fa`），且 `git merge-base --is-ancestor d764789bf 2440f93fa`
  返回非零（反向返回 0，即 `base_of`）
- **THEN** 关系判为 `base_of`，`tide-regate` 以退出码 2 拒绝，输出同时含 `d764789bf` 与 `2440f93fa`
- **AND** 台账不出现该任务的 `task.gate` pass 事件，任务状态不变

#### Scenario: 快照与被判提交相等

- **WHEN** `--merged 2440f93fa --ci-snapshot e294591eb`（首行 `snapshot: paas gitee/main 2440f93fa`）
- **THEN** 关系判为 `equal`，该快照 CI 绿可判 `ci=pass`

#### Scenario: 快照是收集提交的后代

- **WHEN** 被判提交是被判快照基线的祖先（`git merge-base --is-ancestor b40ebe6ff 2440f93fa` 返回 0）
- **THEN** 关系判为 `covers`，CI 绿可判 `ci=pass`

### Requirement: 回退判据必须标明它证明的是分叉点

dispatch 路径在被判 baseSha 无 CI 运行、回退到仓库已推送基线（`gitee/main`）时，SHALL 先证明
该基线是被判提交的祖先（`git merge-base --is-ancestor <B> <J>`），并把关系以
`relation: "branch_point"` 写入 ci 检查的 evidence（连同 `base` 与 `judged` 两个 sha）。

关系不成立或不可读时，`ci` SHALL 记 `unknown` 并点名两个 sha。该检查 MUST NOT 把
`branch_point` 渲染成 `covers`——前者只证明「分叉点那棵树绿过」，后者证明「被判的那棵树绿过」。

#### Scenario: 分叉点关系成立

- **WHEN** 卡片 baseSha 是本地未推送提交，`gitee/main` 是它的祖先，且该基线有 CI 运行
- **THEN** ci 检查 status 可为 `pass`，evidence 含
  `{relation:"branch_point", base:<gitee/main sha>, judged:<baseSha>}`

#### Scenario: 分叉点关系不成立

- **WHEN** `gitee/main` 与卡片 baseSha 互不为祖先（并行改写）
- **THEN** ci 检查为 `unknown`，reason 同时点名两个 sha，MUST NOT 采用该 run 作 pass

### Requirement: 快照钉子的证据随 gate 事件落账

每条以快照 CI 为依据的 gate 判定 SHALL 把 `snapshotPin` 写入 `task.gate` 事件的 ci 证据（或该
事件 detail 的等价位置），字段恰为 `snapshotSha`、`snapshotBaseSha`、`judgedSha`、`relation`。

审计读者 MUST 能从事件分辨「哪一棵树绿了」与「被判的是哪一笔」。四字段任一缺失时，该事件
MUST NOT 被当作完整 gate 证据（`gateEvidenceComplete` 的四检语义不变，缺失由审计侧点名）。

#### Scenario: 绿在事件里可复现

- **WHEN** 一次以 `--ci-snapshot` 指向基线 `2440f93fa` 的 regate 在 `covers` 成立时给出 `pass`
- **THEN** 该任务的 `task.gate` 事件 ci evidence 含四字段，`relation` 为 `equal` 或 `covers`，
  `snapshotBaseSha` 为 `2440f93fa`

#### Scenario: 未证明时不冒充完整证据

- **WHEN** 覆盖证明失败导致 regate 以退出码 2 结束
- **THEN** 不写出带 `snapshotPin` 的 pass 事件；若事件存在，其 `relation` 为 `unproven` 或
  `unrelated` 并点名原因

### Requirement: the branch point is recomputed when the recorded base drifted

When a card's recorded baseSha is not an ancestor of its delivery commit, regate SHALL recompute the true branch point as merge-base(delivery, gitee/main) and use it as the fallback base, recording both values in the event; a delivery with no common ancestor still refuses.

#### Scenario: recorded base drifted past the lane fork
- **WHEN** baseSha is a main commit newer than the lane's fork
- **THEN** the probe judges against merge-base(delivery, main), labels baseRecomputed:true with the original base in evidence

#### Scenario: genuinely unrelated delivery
- **WHEN** the delivery shares no ancestor with main
- **THEN** the refusal stays (unrelated), never a fabricated pass
