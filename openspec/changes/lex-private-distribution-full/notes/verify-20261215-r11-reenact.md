# Verifier evidence — bl-lex-private-distribution-full（第 11 轮复跑）

- wave: backlog-1797287552587-h7cb1u
- baseline: 0fc791efa886d3f0accdafb40af7cb4609088a27
- verdict: 代码侧全绿复现；环境门任务如实保持未勾（BLOCKED needs-environment）
- date: 2026-12-15

## 复跑证据（本机真跑，非口述）

1. **单测全绿**：`bash openspec/changes/lex-private-distribution-full/offline-deliverables/run-offline-tests.sh`
   → `suites=10 failed=0 tests=255`（1.1:35+36 / 2.1:27+39 / 3.1:20+15+18 / 3.2:16+12 / 4.1:37）。
2. **shell 断言全绿**：`bash .../run-offline-shell-tests.sh` → `shell_suites=5 failed=0 assertions=49`
   （0.3:9 / 3.1 ci-guards:7 + secrets:12 / 3.2 drill:7 / 5.1:14）。
3. **openspec strict**：`openspec validate lex-private-distribution-full --strict` → EXIT=0
   （`[INFO] skip_specs`，本 change 无 spec delta，delta 注记在 offline-deliverables/5.2-spec-deltas/）。
4. **compose 逐字节一致**：仓根 `docker-compose.lex-full.yaml` 与
   `offline-deliverables/3.1-fullstack-bundle/docker-compose.lex-full.yaml.template` sha256 均为
   `fab0f7eb5aa9988c4a2da254a46d1ade7287bbf88d27f677b3ed19453970cf92`，match=True。
5. **git 状态**：`git diff 0fc791efa -- . ':!openspec'` 为空——代码与基线零 diff，未造 diff、未重写交付物。
   `.github/workflows/lex-offline-kit-tests.yml` 仍为未跟踪文件（本轮白名单含 `.github/workflows/`，
   由 tide gate 后收录；收录前 CI 判据仍结构性 no-run，carry-forward 不变）。

## 环境门任务（保持未勾，解除条件不变）

0.2（80GB GPU + 干净数据重训）/ 0.3（GPU 实例 + box 连通实测）/ 1.1（0.2 adapter + GPU + lineage 审）/
1.2（依赖 1.1 产物）/ 2.1（权重实物 + CPU 推理运行时 + 断网环境）/ 3.1（离线镜像 digest + 隔离环境一键安装）/
3.2（真机 N→N+1 + 回退演练）/ 4.1（wire 会签 + 可拆分视图 + 主窗口 GO）/ 5.1（隔离环境整机冒烟）/
5.2（其余任务交付后归档同步）——全部 BLOCKED（needs-environment），持有人与解除条件见 tasks.md 各条注记。

## 复现命令

```bash
bash openspec/changes/lex-private-distribution-full/offline-deliverables/run-offline-tests.sh
bash openspec/changes/lex-private-distribution-full/offline-deliverables/run-offline-shell-tests.sh
openspec validate lex-private-distribution-full --strict
```
