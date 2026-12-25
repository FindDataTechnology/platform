# 审核岗证据 — bl-platform-single-node-unpin--2.1（第 2 轮 / 本波次）

- verdict: **BLOCK（打回）**
- byRole: reviewer（tide-reviewer）
- wave: backlog-1797126138179-9xy67p
- at: 2026-12-13
- baseline: d7105db175d918ec819caec40c1d0666d5e3d097（= HEAD，工作树未提交）
- branch: drive/platform-singl

## 一、spec 对拍（逐条）

- `.openspec.yaml` 为 `skip_specs: true`，无 `specs/` delta；`openspec validate platform-single-node-unpin --strict` → `Change 'platform-single-node-unpin' is valid` rc=0（INFO: zero deltas accepted）。故合同 = proposal.md 判据 + tasks.yaml acceptance。
- 核心 Requirement（proposal.md:21-23）：nodeSelector 从单节点钉死改为「标签选择器 + 至少两节点容忍」。实测**零实施**：

```
$ kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'
{"kubernetes.io/hostname":"cheap-7"}
$ kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.affinity}'
（空）
$ kubectl --context cheap get pods -n fd-prod -l app.kubernetes.io/name=platform -o wide
platform-6f64555bbb-lthfh   2/2  Running  18m  100.64.0.14  cheap-7
$ grep -nE '^- \[.\] 1\.2' tasks.md
6:- [ ] 1.2 nodeSelector 解钉死 ...
```

- 源侧同钉：`/Users/chengsishi/finddata/fd-infra-deploy/all-services/prod/platform.yaml:63-64` 仍 `nodeSelector: kubernetes.io/hostname: cheap-7`。
- 公网 `curl` = HTTP 200，但那是 cheap-7 健康时的现状，不证明解钉。

## 二、判据/代码质量发现（ponytail）

1. **[must-fix] 核心 Requirement 零实施，2.1 无实现可审**（proposal.md:21-23 / tasks.md:6 / platform.yaml:63-64）。复现见上。1.2 前置未勾、selector 仍钉死 → review 无通过基础。
2. **[must-fix] 卡面验收门无判别力**（tasks.yaml:32-35）。`id=node-selector-unpinned`、kind=command-succeeds，但命令只读 jsonpath、不断言内容：钉死态输出 `{"kubernetes.io/hostname":"cheap-7"}` rc=0，「解钉」态同样 rc=0。判据在真实数据上不触发（criterion-must-fire-on-real-data + verification-chain-must-reach-the-judge）。修法：断言输出不含 `kubernetes.io/hostname` 且含 `fd-role`。
3. **[must-fix] `-l app=platform` 空匹配恒绿**（tasks.yaml:23 的 1.2、tasks.yaml:43-45 的 3.1）。复跑 `kubectl --context cheap get pods -n fd-prod -l app=platform --field-selector status.phase=Running` → `No resources found in fd-prod namespace.` rc=0；deploy 真实标签 `app.kubernetes.io/name=platform`（本轮 `-o jsonpath='{.spec.template.metadata.labels}'` 实证）。两态输出逐字节相同。
4. **[must-fix] 1.2 第二半「offsite 同步恢复」前提为假**。复跑 `kubectl --context cheap get jobs -n fd-prod --sort-by=.metadata.creationTimestamp`：最近 Complete 为 `platform-state-offsite-29943025`（6d7h 前）；其后 `29945905/29947345/29948785/29950225/29951665` 连续 5 次 `Failed 0/1`（最近 7h24m 前）。无可信离机副本可回灌。
5. **[should-fix] 空库/属主风险未消除**（tasks.md:96-98 实测记录）：cheap-8 `/opt/platform` root:root 755、cheap-5 `data/app.db` 仅 4096B 空壳，无 initContainer 哨兵 `[ -s /data/data/app.db ] || exit 1`；切 selector 得到空库 Running 或 EACCES CrashLoop，而非成功解钉。
6. **[should-fix] 真解钉须改部署仓 git 源**（tasks.md:92-106，第三/四轮两次实证）：ArgoCD `all-services-prod` selfHeal=true 会打回 kubectl patch；`platform.yaml:63-64` 不改则集群侧变更不持久。

## 三、工作区四硬约束

1. 判据必须在真实数据上触发（有负向对照）：**不过**——发现 2、3 的判据在钉死/解钉两态均 rc=0，无负向对照。
2. 验证链走到真正判定那一环：本轮直接读集群 deploy/pod/标签/jobs 与部署仓源文件，走到判定环；判定结果为「未解钉」。
3. 闭环探针与定时读者：不适用（本 change 为部署配置，非数据管线）；无 unpinned 探针 + 定时读者。
4. 抓数据走爬虫平台：不适用。
- 四约束逐维独立判定；维度 1 已 fail，构成 block 证据之一（不替代维度一 spec 结论）。

## 四、工作区边界（越界点名）

- 本卡 `files: []`，本轮只新增本 notes 文件（允许）。
- `.facet-acp-sessions.json:1` 被改（harness ACP 会话遥测，非 feature code，不得入库）——越界点名，非本卡实施产出。
- `tasks.md` 的 M 来自前序实施卡，非本轮 reviewer 改动。
- 未跑全量套件：本 change 文档型，无 `node --test` 声明（grep 仅在旧 review note 中出现"无声明"）；`openspec validate --strict` rc=0。
- 未合并 main：HEAD == 基线 d7105db17，`base..HEAD` 零提交，无 MERGE_HEAD。
- 未 commit：HEAD 仍 d7105db17。

## 五、复跑命令

```bash
export PATH="/opt/homebrew/bin:$PATH"
kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'
kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.affinity}'
kubectl --context cheap get pods -n fd-prod -l app.kubernetes.io/name=platform -o wide
kubectl --context cheap get pods -n fd-prod -l app=platform --field-selector status.phase=Running
kubectl --context cheap get jobs -n fd-prod --sort-by=.metadata.creationTimestamp
grep -n -A2 'nodeSelector' /Users/chengsishi/finddata/fd-infra-deploy/all-services/prod/platform.yaml
openspec validate platform-single-node-unpin --strict
```

## 六、解除条件（1.2 真做完后再来审 2.1）

1. fd-infra-deploy `all-services/prod/platform.yaml:63-64` nodeSelector 改 git 源为 `fd-role=platform-host`（非 kubectl patch，selfHeal 会打回）；
2. cheap-8（及恢复后的 cheap-5）`/opt/platform` 预置真库或加 initContainer 哨兵拒绝空库；
3. 修 `platform-state-offsite` / `platform-state-backup`，取得可信离机副本；
4. 把 tasks.yaml 的 2.1/1.2/3.1 门改为能红的内容断言（不含 hostname 键、真标签选择器、spec.nodeName != cheap-7）。

## 七、留痕说明

本会话 fd-memory MCP 连接失败（AUTH_HEADER_REJECTED，HTTP 401），`memory_write_page` 不可用，无法写 `tide/backlog-1797126138179-9xy67p/review/platform-single-node-unpin` 页。权威表态按卡面 FINAL STEP 落 `tide review-state`（wave_reviews 行，admit 读的就是它）。本文件仅人类可读证据副本。
