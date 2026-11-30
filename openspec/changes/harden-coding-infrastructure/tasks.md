# Tasks

## 1. stale-checkout 甄别（补 check_worktree_hygiene 唯一盲区）

- [ ] 1.1 `is_dirty` 加逐文件 hash 甄别：`git hash-object <f>` 对 `<remote>:<f>` 相等 = 幻影，剔出真改动、单计 `phantom`；验证：对今天主 checkout 实测——50 个"未提交"里识别出 26 个幻影、17 真改动、0 新文件，与手动盘一致。
- [ ] 1.2 卫生报告单列「幻影 N / 真 N」，不再把幻影计脏；验证：一棵全幻影树判为可回收、不阻塞；一棵真改动树仍判 LIVE。
- [ ] 1.3 生成物造脏与幻影叠加时不误判（`graphify-out/` 等）；验证：既有过滤测试仍绿 + 幻影测试新增通过。

## 2. 主 checkout 禁提交闸（只读基座）

- [ ] 2.1 提交前置：主 checkout 且（`origin/main..HEAD` 非空 或 非幻影改动存在）→ 拒绝，提示开 worktree；验证：在落后基的主 checkout 尝试提交被拦、给出 worktree 路径；`SKIP_MAINCHECKOUT=1` 可逃生。
- [ ] 2.2 干净的主 checkout 不阻塞只读操作；验证：无分叉时 fetch/status/只读检查照常。

## 3. 真实性验证闸（跨边界必须真跑）

- [ ] 3.1 写验证真实性判据模板（改动面 → 是否真跑）；验证：descriptor/服务启动/协议适配/落盘 类改动的验收条目必须点名真跑测试名，纯函数类豁免。
- [ ] 3.2 用今天 `composeDescriptor 丢 workspace.shared` 的红证校准判据：mock-only 时 bug 不被捕获、真跑路径可捕获；验证：该红证在模板里作为范例。

## 4. fd-workspace 纳卫生链

- [ ] 4.1 加卫生项调 `fd-workspace --root <ws> doctor`，机检共享工作区可用性（盘/认领/配置）；验证：doctor 绿时卫生项绿、盘缺失/认领残留时红。
- [ ] 4.2 登记进 `fd_hygiene_check.sh` 条目 + `chain-probes.json`（若适用）；验证：跑一遍卫生链，该条目出结果。

## 5. 验收

- [ ] 5.1 全量：对当前盘面跑卫生链，报告能白纸黑字给出「X 死树 / Y 越界 / Z 幻影 / 主 checkout 分叉」且各对应整改动作；验证：数字与本次体检一致。
- [ ] 5.2 红证：故意造一棵全幻影树 + 一棵真改动树，工具分流正确（幻影可回收、真改动保留）；验证：两树分流断言通过。