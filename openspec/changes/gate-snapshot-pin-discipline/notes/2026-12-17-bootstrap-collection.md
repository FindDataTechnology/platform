# bootstrap 例外审计 — 2.2/2.3 真交付收编（2026-12-17 05:0x，用户 12-15 授权通道）

## 为什么走例外
- lane 分支（drive/gate-snapshot-，3b4248ab0）上有 2.1/2.2/2.3 的**真实现**：
  tide-regate 的 --ci-snapshot-base 解析/规范化/relation 拒绝（exit 2）、
  settle-collected 透传、gate-probes 的 branch_point 证明、test-tide-regate-snapshot-pin（14 例）。
- 但 review-verify 卡连续 7 次派发全部 `claim_backoff_exhausted`（10 lane 并发写台账），
  且卡的 gate 每轮重算为 `unknown missing=[ci]`——lane 交付在 gitee 分支上
  GitHub CI 看不见，这正是 `tide-lane-delivery-lands-on-main` 描述的环。
- 收编堵死 → merge 卡永远等不到 review → 快照 CI 的 snapshot-pin 红永远不消。

## 做法
1. 以 gitee/main 为 ours、lane 3b4248ab0 为 theirs、真 merge-base（1c06e17c0）做
   三路收编：regate/settle-collected/probes/dispatch 按 hunk 合（probes 处 main 侧
   更新，pin 接线从 lane 侧 graft：import + branchPointProof 门 + 可注入 isAncestor）；
2. **修了两个 lane 交付里的真缺陷**：
   - 既有 7 个 fallback 测试假 sha 过不了真祖先证明 → fixture 注入 `isAncestor: () => true`；
   - regate 的「--merged 不在 gitee/main|HEAD」预检先于 pin 证明拒人——把
     `--ci-snapshot` 在场的判定交给更强的 pin 证明（它的 'unrelated' 场景就是这个形状）。
3. 验证：regate-pin + snapshot-pin + gate-probes + judge-tree 共 104/104 绿，biome 净。

## 回滚
`git revert <this sha>` 即可（不动 main 既有行为的部分全部按 hunk 合入）。
