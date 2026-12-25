# Review-Verify Round 118 (2026-12-16 19:35 CST)

## Context
Change: `bl-platform-single-node-unpin--review-verify` (wave `backlog-1797418905860-8zk2ke`)
Baseline: `9f95551998b5c063a6e618b186832d93283e2831`
HEAD: `c3556c3bcc8be37aed8d6c8183ed158af4bbb81a`
Previous worker round 117: 1.1/1.2/1.3 all `[ ]`, 解钉未发生，nodeSelector 仍钉 cheap-7。

## Reviewer Face (Verdict: FAIL / BLOCK)

### Evidence
1. **Zero implementation diff** (基线 9f9555199..HEAD):
   - 仅 4 个 verify notes (+14×4) + tasks.md 注记 (+27/-2) = +83/-2 lines
   - 无任何代码/部署文件/配置文件改动
   - Tasks 1.1/1.2/1.3 全部 `[ ]` 未勾（第 117 轮仍 BLOCKED(needs-environment)）

2. **Live cluster state (2026-12-16 19:31 CST, context cheap)**:
   - `kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'` → `{"kubernetes.io/hostname":"cheap-7"}` (仍钉死)
   - `spec.template.spec.affinity` 空
   - Pod `platform-5778658d4f-hpbl2` 2/2 Running on `cheap-7` (IP 100.64.0.14), age 4h59m
   - Node `cheap-7`: Taints 空，DiskPressure=False@07:12:44Z，Ready=True@07:12:44Z（止血表面齐备但解钉未发生）

3. **Implementation target is external repo** (`fd-infra-deploy/all-services/prod/platform.yaml:63-64`):
   - 第 117 轮 grep 无 `fd-role`/`nodeAffinity` 命中
   - 本簇白名单仅 `openspec/changes/platform-single-node-unpin/tasks.md`（`tasks.yaml:18-19`）
   - 约束⑤ `subproject-task` 违规：实现面在独立仓，本簇无白名单

4. **Criterion defects (第 44 次复证)**:
   - `kubectl -l app=platform` → 空列表 rc=0，与不存在标签对照组逐字同输出（真标签 `app.kubernetes.io/name=platform`）
   - `describe node cheap-7 | grep -v 'disk-pressure'` 双态恒 rc=0
   - `nodeSelector jsonpath` command-succeeds 对「钉死/解钉」两态都 rc=0
   - ⇒ `criterion-must-fire-on-real-data` + `verification-chain-must-reach-the-judge` 违规

5. **Proposal 判据未达成**: "platform 在 cheap-7 taint 时仍能调度到其他节点"、 "公网 502→200" —— 解钉零实现，nodeSelector 仍钉。

### Ledger Write
```
tide review-state bl-platform-single-node-unpin--review-verify --verdict fail --reasons "零实现...未达成。" --db "/Users/chengsishi/.facet/tide.db"
```
→ `wave_reviews` id=1823, verdict=block, reviewer=chengsishi, round=1, reasons 非空

## Verifier Face (Verdict: BLOCK / rc=2)

### Evidence
Ran deterministic gate:
```
node scripts/tide-regate.mjs bl-platform-single-node-unpin--review-verify --role verifier --db "/Users/chengsishi/.facet/tide.db"
```
Output:
```
bl-platform-single-node-unpin--review-verify [running] → verdict unknown (missing: ci)
  file-whitelist: pass — 2 path(s) outside derived scope
  ci: unknown — no CI run for commit 9f9555199 yet (nor for its pushed base ac3d6ab2d)
  acceptance: pass
  openspec: pass
```
Exit code: 2 (unknown)

### Analysis
- `acceptance: pass` 是机械绿：command-succeeds 判据在真值「钉死」时仍 rc=0
- 真实判定点（deploy nodeSelector 内容）显示未解钉
- CI 无 run（分支未推公开仓）⇒ `ci: unknown` → gate verdict `unknown` → rc=2
- Verifier 职责：如实报告机械 pass + 真实判据 fail → 此轮 **BLOCK**

## Reasons for BLOCK
1. 零实现（基线到 HEAD 仅文档/notes 改动）
2. 真集群 nodeSelector 仍钉 `{"kubernetes.io/hostname":"cheap-7"}`，pod 仍在 cheap-7
3. 实现面在 `fd-infra-deploy` 独立仓，本簇无白名单（subproject-task）
4. 判据空洞第 44 次复证（criterion-must-fire-on-real-data）
5. Tasks 1.1/1.2/1.3 全 `[ ]` 未勾，无「已验证」

## Resolution Required
- 调度岗：把 `fd-infra-deploy/all-services/prod/platform.yaml:63-64` 解钉面重分簇（repo=fd-infra-deploy，独立 worktree 清 UU）并扩白名单
- 数据面：cheap-5/8 `/opt/platform` 预置真库/改 PVC，或加 initContainer 哨兵
- 1.1 止血达成：cheap-7 磁盘 <80% 稳定 24h
- 判据重写：`tasks.yaml:21-23` 改为可判红断言（真标签 `app.kubernetes.io/name=platform` + 断言 pod spec.nodeName ≠ cheap-7）
- 真机/CI 轮复核后由真机轮勾选