# 审核岗证据 — bl-platform-single-node-unpin--2.1

- verdict: **BLOCK（打回）**
- byRole: reviewer（tide-reviewer）
- at: 2026-12-13（波次 backlog-1797090848014-8yaxmi）
- baseline: 512804e86695b63d380a93666dc50b7f8b540294（= HEAD，工作树未提交）
- branch: drive/platform-singl

## 一、spec 对拍

- `.openspec.yaml` 声明 `skip_specs: true`，无 `specs/` delta；`openspec validate platform-single-node-unpin --strict` → `Change 'platform-single-node-unpin' is valid`（rc=0，INFO 明示零 delta 被接受）。故合同 = proposal.md 判据 + tasks.yaml acceptance。
- 合同条款：proposal.md:21-23「nodeSelector 从单节点钉死改为标签选择器 + 至少两节点容忍」。
- 实测（原样卡面命令）：

```
$ kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'
{"kubernetes.io/hostname":"cheap-7"}
rc=0

$ kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.affinity}'
（空）
```

- 源侧同钉：`fd-infra-deploy/all-services/prod/platform.yaml:63-64`（本地 HEAD 8bb780d 与 `gitee/main` 同）仍是 `nodeSelector: kubernetes.io/hostname: cheap-7`。
- `tasks.md:6` 的 1.2 仍为 `[ ]`。结论：本 change 的核心 Requirement **零实施**，2.1 无实现可审。

## 二、判据与代码质量发现（ponytail）

1. **[must-fix] 卡面验收门无判别力**（tasks.yaml:32-35）
   - 复现：原样命令在「钉死」状态输出 `{"kubernetes.io/hostname":"cheap-7"}` 且 rc=0；「解钉」状态同样 rc=0。id 叫 `node-selector-unpinned`，却没有任何 unpinned 断言。
   - 修法：断言输出不含 `kubernetes.io/hostname`，并要求 `fd-role=platform-host` 的可调度节点数 ≥2（见 3.1 门）。
2. **[must-fix] `-l app=platform` 空匹配恒绿**（tasks.yaml:23、:43-45）
   - 复现：`kubectl --context cheap get pods -n fd-prod -l app=platform --field-selector status.phase=Running` → `No resources found in fd-prod namespace.`，rc=0。真实标签是 `app.kubernetes.io/name=platform`（上一轮 tasks.md 第六节已记录，本轮复核仍然如此）。
   - 影响：1.2 / 3.1 门在「已解钉」和「仍钉死」两态输出逐字节相同，判不了任何状态。
3. **[must-fix] 「至少两节点容忍」当期物理不成立**
   - 复现：`kubectl --context cheap get node cheap-5 -o jsonpath='{.spec.unschedulable}'` → `true`（cordon，taint timeAdded=2026-12-11T23:36:35Z）。带 `fd-role=platform-host` 的可调度节点只剩 cheap-8。
4. **[must-fix] 换节点无恢复源**
   - 复现：`kubectl --context cheap get jobs -n fd-prod` → `platform-state-offsite-29950225 Failed`、`platform-state-backup-29950195 Failed`（均 22h 前）；更早 `-29948785 / -29948755`（46h）也 Failed。1.2 第二半「platform-state-offsite 同步恢复」前提为假。
5. **[should-fix] 空库/属主风险未消除**（tasks.md 第三/四轮实测）：cheap-8 `/opt/platform` 为 root:root 755，容器非 root 起 pod 即 `EACCES: permission denied, mkdir '/data/auth'`；cheap-5 `data/app.db` 仅 4096B 空壳。切 selector 前需 initContainer 哨兵 `[ -s /data/data/app.db ] || exit 1` 或预置真库。

## 三、工作区四约束

1. 只改点名文件：本卡 `files: []`，本轮未改任何文件；`tasks.md` 的 M 来自前序实施卡，notes/ 为证据文件（本轮新增本文件）。
   越界项：`.facet-acp-sessions.json:1`（追加 3 个 ACP 会话 id）——harness 遥测，非 feature code，**不得入库**（verifier 已记 1 path outside scope）。
2. 未跑全量测试：本轮未跑任何全量套件；本 change 文档型，声明校验 `openspec validate --strict` rc=0。无 tasks.md 声明的 `node --test` 单文件。
3. 未合并 main：HEAD == 基线 512804e86；`base..HEAD` 零提交；无 MERGE_HEAD。
4. 未 commit：`git rev-parse HEAD` 仍 512804e86，工作树只有前序卡的 tasks.md 改动与 notes。

## 四、复跑命令

```bash
export PATH="/opt/homebrew/bin:$PATH"
kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'
kubectl --context cheap get pods -n fd-prod -l app=platform --field-selector status.phase=Running
kubectl --context cheap get node cheap-5 -o jsonpath='{.spec.unschedulable}'
kubectl --context cheap get jobs -n fd-prod --sort-by=.metadata.creationTimestamp
openspec validate platform-single-node-unpin --strict
```

## 五、解除条件（1.2 真做完后再来审 2.1）

1. 在 fd-infra-deploy 改 `all-services/prod/platform.yaml` 的 nodeSelector 为 `fd-role=platform-host`（git 源，非 kubectl patch；ArgoCD selfHeal=true 会打回）；
2. cheap-8（及恢复后的 cheap-5）预置 `/opt/platform` 真库，或加 initContainer 哨兵拒绝空库；
3. 修 `platform-state-offsite` / `platform-state-backup`，取得可信离机副本；
4. 解 cheap-5 cordon，保证至少 2 个可调度 platform-host 节点；
5. 把 tasks.yaml 的 2.1/1.2/3.1 门改为能红的内容断言。

## 六、留痕说明

本会话**未接入 fd-memory MCP**（tool_search 无 `memory_query` / `memory_read_page` / `memory_write_page`），无法写 `tide/backlog-1797090848014-8yaxmi/review/platform-single-node-unpin` 页；权威表态已按卡面 FINAL STEP 落 `tide review-state`（wave_reviews 行，admit 读的就是它）。本文件仅为人类可读证据副本。
