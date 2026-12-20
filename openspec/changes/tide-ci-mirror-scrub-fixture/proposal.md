---
story: none
story_exempt_reason: "纯工具/测试基建：测试里的私有仓名夹具让 make-public-snapshot 的禁品闸连续拒发 CI 快照，CI 停摆直接卡住 27 张等判词的台账卡，属机制面修复"
---

# Proposal: tide-ci-mirror-scrub-fixture — 测试夹具不再带私有仓名，CI 快照恢复发布

## Why（2026-12-20 03:0x 实测）

- GitHub 镜像仓 `FindDataTechnology/platform` 最后一次成功发布的快照是 `f49e3eb54`（= gitee/main `26945e2e2`，2026-12-19 18:38 CST），该次 CI 已跑完：19 checks / 9 failed / 0 pending → 红。
- 自 2026-12-19 20:42 CST 起，`paas_ci_mirror_sync.sh` 每一拍（泵的 maint_run，每 1200s）都拒发新快照，日志 `/tmp/paas-ci-mirror.log`：
  ```
  ✗ forbidden patterns found (2):
    scripts/test-pull-plan-priority-fidelity.mjs:101 [private repo name] { changeId: "sat", mode: "pool", at: NOW, priority: 10, repo: "/w/fd-infra-deploy" },
    scripts/test-pull-plan-priority-fidelity.mjs:103 [private repo name] assert.equal(out[0].repo, "/w/fd-infra-deploy");
  ✗ scrub or exclude the files above, then re-run
    ✗ snapshot refused — see /tmp/paas-ci-mirror.log
  ```
- 结果：gitee/main 之后的提交（当前已领先公共基线 5+ 个提交，HEAD `baa180190`）都没有 CI run；`gh run list -R FindDataTechnology/platform` 最新 run 仍停在 18:41 的 `f49e3eb54`。
- 台账后果：blocked/ready 卡里 27 张的 ci 检查是 `unknown: no CI run for commit … yet`（其中 2 张 `CI: in_progress` 实为旧静息态），涉及 22 个 change；这些 change 还有 26 张 queued 下游卡（review 18 / verify 6 / implement 2）。
- 该字面量是 `mergePlan` 透传 `repo` 字段的任意夹具值（测试只断言 `out[0].repo === 入参`），无任何机制语义；换成中性占位名即可，不必进 `ALLOWED` 豁免表（避免豁免膨胀）。
- 对照先例：`scripts/lib/pull-plan.test.mjs` 的部署仓路径是机制本身，已走 ALLOWED 豁免（2026-12-18）；本文件的两处不是。

## What Changes

1. `scripts/test-pull-plan-priority-fidelity.mjs` L101、L103 的夹具值 `/w/fd-infra-deploy` 改为中性占位名 `/w/example-repo`（仅字符串替换，断言语义不变）。

## Out of Scope

- 不改 `scripts/make-public-snapshot.mjs` 的禁品模式表或 `ALLOWED` 豁免表；
- 不修 18:38 快照 f49e3eb54 自身的 9 个 failed check（是另一件事，需单独诊断）；
- 不碰 `paas_ci_mirror_sync.sh` 的节奏与 lineage 策略。

## Acceptance

- `node --test scripts/test-pull-plan-priority-fidelity.mjs` 全绿（改前 17 pass / 0 fail）；
- `grep -n fd-infra-deploy scripts/test-pull-plan-priority-fidelity.mjs` 无命中（红→绿判据）；
- 合并后下一拍 mirror tick 日志出现 `✓ published` / `✓ CI mirror is current`，不再 `snapshot refused`。