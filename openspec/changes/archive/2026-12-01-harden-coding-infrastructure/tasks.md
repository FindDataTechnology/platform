# Tasks

## 1. stale-checkout 甄别（补 check_worktree_hygiene 唯一盲区）

- [x] 1.1 `is_dirty` 加逐文件 hash 甄别（`fd-infra-deploy/tools/check_worktree_hygiene.py`，提交 `86e2f30b`）：`remote_ref` 下 `git hash-object <f>` == `<remote>:<f>` 即幻影，剔出真改动、单计 phantom（第4返回值）。验证：对主 checkout 实测——旧行为 54，新行为 26 真 / **28 幻影**（体检手动约 26，量级一致）；无 remote_ref 退旧行为。
- [x] 1.2 报告单列幻影：classify 里 `rec["phantom"]` 随 SAFE/DIRTY 记录带出；幻影不计脏。验证：`--self-test` 6 个新用例——内容==远端判干净+phantom>0、内容真不同判脏+phantom=0、无 remote_ref 旧行为。
- [x] 1.3 生成物过滤与幻影叠加不误判：生成物先被过滤、幻影在剩余真实改动里再判，互不干扰。验证：既有 `生成物 tracked 删除不算活`/`blocked` 用例仍绿 + 幻影用例新增通过，`--self-test` 整体 PASS。

## 2. 主 checkout 禁提交闸（只读基座）

- [x] 2.1 主 checkout 禁提交（`precommit_main_checkout.py` + paas `.githooks/pre-commit` `64410f22d`）：main checkout 本地 main 与 origin 不同步→拒；worktree 放行；判不出放行；SKIP 逃生。验证：paas 主 checkout 实测拒（领先17/落后149）。
- [x] 2.2 干净主 checkout（HEAD==origin）不拦；只读不受影响。验证：HEAD==base exit 0；worktree 恒 0。

## 3. 真实性验证闸（跨边界必须真跑）

- [~] 3.1 验证真实性判据（改动面 → 是否真跑）：判据已写进 spec `verification-authenticity`（3 条 requirement：跨边界必须真跑 / 按改动面判定不全量 / 具名证据）。落地成**动作前证前提**的具象工具见 3.3。模板化到 review checklist 留作后续（无自动强制，避免假阳性卡纯逻辑改动）。
- [x] 3.2 红证范式：`composeDescriptor 丢 workspace.shared`——mock-only 全绿、真 ChildManager+真盘捕获；已作为 spec 的范例场景 + 记忆 [[collab-dev-workspace-shipped]] 记录。

## 3b. stale-ref 守卫（组 3 具象化，本事故驱动）

- [x] 3.3 `fd-infra-deploy/tools/verify_ref_fresh.py`（提交 `54adcab0`）：rebase/push 前证明 ref 含已知最新 sha（`--must-contain`），缺则退 1「过期基线别覆盖」、读不到退 2。验证：绿（含 0aa16c9b）exit 0 / 红（虚构 sha）exit 1。根因见记忆 [[stale-ref-rebase-clobbers-parallel-commit]]（2026-12-01 我用过期 ref 覆盖了并行提交 3157d096，已恢复）。

## 4. fd-workspace 纳卫生链

- [x] 4.1 卫生链第 56 项 `check_workspace_health`（`fd-infra-deploy/tools/fd_hygiene_check.sh`，提交 `09044a2e`）：对 `$ROOT` 跑 `fd-workspace doctor`；绿=盘在可写无过期认领，退1=红，模块缺失/跑不动=退2 判不出。验证：`--only 56` 绿；不可写盘 doctor exit=1→卫生红；模块缺失→判不出。
- [x] 4.2 登记进卫生链 `run 56`（自动进整链与 `--only`）；无需 chain-probes.json（那是链探针，卫生链是另一套）。验证：`--only 56` 出结果。

## 5. 验收

- [x] 5.1 报告白纸黑字给幻影数（`check_worktree_hygiene.py` ②段 `c6d5a27a`）：对造出的幻影树，report 输出「stale-checkout 幻影 1 条（不计脏）」+ 逐行「幻影 N」。验证：合成幻影树实测报告含幻影行。
- [x] 5.2 红证：合成全幻影树（脏=False 真=0 幻影=1，可回收）+ 真改动树（脏=True 真=1 幻影=0，保留），分流正确。验证：两树断言 PASS。