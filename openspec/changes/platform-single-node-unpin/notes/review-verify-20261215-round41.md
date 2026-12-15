# Review + Verify — bl-platform-single-node-unpin--review-verify（第 41 轮）

- **verdict: BLOCK(needs-environment + 结构缺陷)** — reviewer=tide-reviewer(CLAUD... session)
- judged object: commit `d5cf17aee`(基线 f073dd069..HEAD, 工作树 drive/platform-singl), live cluster 复证 2026-12-15 ~09:2x CST

## 四维审查

1. **Spec 一致性 BLOCK (must-fix)**: `skip_specs: true`、无 `specs/` 目录，de facto 契约 = proposal.md 三条判据，三条全部未达成：
   - 判据①（taint 时仍可调度到其他节点）未实现：在线 `kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'` → `{"kubernetes.io/hostname":"cheap-7"}`；`affinity` 空；replicas=1、pod 2/2 全在 cheap-7。
   - 根治（无第二节点亲和/数据方案）零代码改动：交付 d5cf17aee 只含 tasks.md（第四十轮记录）+ 6 个 notes/verify-*.md，无实现面。
2. **代码质量**: 交付为纯文档记录，记录内事实我逐条复证全部为真（platform.yaml:63-64 仍钉；fd-infra-deploy 4 文件 UU merge @87eb28eb；真实标签 2/2 Running；offsite CronJob suspend=false/lastSuccess=2026-12-14T18:38:56Z）→ 记录可信、无代码缺陷。should-fix：40 轮历史全内联在 tasks.md 单行（可读性差，非阻塞）。
3. **硬约束**:
   - **criterion-must-fire-on-real-data FAIL (must-fix)**: 卡面三处判据空洞，本轮活体复现 positive+negative 双向对照：①真实标签 `app.kubernetes.io/name=platform` 恰有 2/2 Running 的 pod，卡面 `-l app=platform` 却输出 `No resources found in fd-prod namespace.`、rc=0（positive 对照：桩死目标答绿）；②platform 全躺时该命令输出一字不差（negative 对照：失真也绿）。第 18 次报调度岗（tasks.yaml:23/:34/:45）。
   - verification-chain-must-reach-the-judge: gate 的 acceptance 只判 rc，未到 selector 内容/pod 落点。我亲自走到底：在线 selector 仍钉 cheap-7 ⇒ 判定环结论 = NOT DONE。
   - **subproject-task VIOLATION (must-fix, 报调度岗)**: 1.2 实现面在独立仓 fd-infra-deploy（白名单无该面），该仓 4 文件 UU 未解；本卡结构性无法完成。change 需重新划界或跨簇开窗。
   - closed-loop: drain 演练闭环尚无第二节点数据方案（hostPath `/opt/platform` type: Directory 在 cheap-7，6.3G 活跃库），闭环不成立，合并前必须消除。
4. **词汇**: 扫 CONTEXT.md Language `_Avoid_` 全表于本轮 diff（第四十轮记录 + 6 notes），无踩雷。

## VERIFY（真跑）

```
$ kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'
{"kubernetes.io/hostname":"cheap-7"}   rc=0      ← 判据恒绿但真值未达成（仍钉死）
$ kubectl --context cheap get pods -n fd-prod -l app=platform --field-selector status.phase=Running
No resources found in fd-prod namespace.      rc=0   ← 0 命中；真实标签同分钟 2/2 Running
$ openspec validate platform-single-node-unpin --strict
Change 'platform-single-node-unpin' is valid   rc=0    (skip_specs: zero deltas accepted)
$ curl -s -o /dev/null -w '%{http_code}' https://platform.finddatatech.cloud/
200   ← taint 未在场时的现状，非 change 目标证据
$ gh run list --commit d5cf17aee/f073dd069 --limit 3   → 空（无 run）
$ git merge-base --is-ancestor d5cf17aee origin/drive/platform-singl → NOT ancestor（远端已进 1.1 交付 3078067fd）
```

结论：gate 的 acceptance/openspec 在卡面口径下皆绿（acceptance rc=0 空洞判绿），ci unknown。
真正判定环实测 = selector 仍钉死、无第二节点方案 ⇒ 判 **NOT DONE**。