# 2026-12-09 跨仓实现状态（commits 在分支，未合 live 线）

实现已完成并验证，但**落在 impl 分支、未合入各仓 live 主干**（是本 change 3.0「成对落地」的中间态）：

## fleet-packs 侧
- branch `impl/tide-pack-gate` @ `5d43e3c`（1 commit ahead of main，可 FF）：
  - template.json fleet.orchestration → supervisor/[]（修 drift）
  - cast_fleet_template.py run_prevalidation 增 validateTideTopology 步（六岗 set-equal；缺 node/paas 拒铸不 SKIPPED）
  - scripts/test_tide_build_gate.py 5 测试全绿（clean绿/注入handoff红/缺paas拒铸/非tide SKIPPED/零漂移）
- **未合 main 的原因**：`~/finddata/fleet-packs` 工作树被另一会话改脏（20 tracked: commitment/*、tide/tide-coding-fleet/manifest.json 等），按并发纪律不往脏树强 merge。待该会话收尾或换干净 worktree 再合。

## paas 侧
- branch `impl/tide-pack` @ `dfd122c29`：仅 server/tide-topology.test.js 加 FP_PACKS_ROOT 覆盖（支持双 worktree），FP_PACKS_ROOT=…/fp-tidepack 时 6/6 绿。
- 与 integrate/tide 分歧（integrate/tide 领先 10 提交=本会话其他工作）；此 commit 可 cherry-pick，仅 1 个 test 文件。

## 结论
change 代码 done + 验；**归档前置 = 两仓 impl 分支合入各自 live 主干**（fleet-packs main 干净化后 FF；paas cherry-pick FP_PACKS_ROOT）。在合并前不勾 tasks、不归档，避免"分支即完成"的假象。
