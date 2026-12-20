# tide-ci-mirror-scrub-fixture delta

## ADDED Requirements

### Requirement: 优先级透传测试的 repo 夹具不得含私有仓名

`scripts/test-pull-plan-priority-fidelity.mjs` 中 `mergePlan` 透传 `repo` 字段的夹具值 MUST 使用中性占位名
（如 `/w/example-repo`），MUST NOT 出现私有仓名 `fd-infra-deploy`（或 `fd-craw-private`）；断言 MUST 仍逐值
验证 `repo` 字段随条目穿过 `mergePlan`。

#### Scenario: 禁品闸不再点名该测试

- **WHEN** `grep -n fd-infra-deploy scripts/test-pull-plan-priority-fidelity.mjs`
- **THEN** 无命中（exit 1），`make-public-snapshot` 的 `[private repo name]` 禁品闸不再在这两行命中

#### Scenario: 透传断言语义不变

- **WHEN** `node --test scripts/test-pull-plan-priority-fidelity.mjs`
- **THEN** 17 pass / 0 fail；`mergePlan([], [{ changeId: "sat", mode: "pool", at: NOW, priority: 10, repo: "/w/example-repo" }], { now: NOW })` 的 `out[0].repo` 等于 `/w/example-repo`

### Requirement: CI 快照发布恢复（合并后的观测判据）

合并本 change 之后，下一拍 `paas_ci_mirror_sync.sh` MUST 能够切出并发布新快照（不再因本文件被
`forbidden patterns` 拒绝）。

#### Scenario: mirror tick 不再 snapshot refused

- **WHEN** 合并后的某个 pump maint mirror 拍（≤1200s）跑完
- **THEN** `/tmp/paas-ci-mirror.log` 出现 `✓ published` 或 `✓ CI mirror is current`，且无
  `scripts/test-pull-plan-priority-fidelity.mjs` 的 `forbidden patterns` 行