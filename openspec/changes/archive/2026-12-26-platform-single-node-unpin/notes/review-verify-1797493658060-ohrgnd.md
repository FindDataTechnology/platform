# Review + Verify — bl-platform-single-node-unpin--review-verify（波次 backlog-1797493658060-ohrgnd）

- verdict: **fail / block**
- 基线 260fb051e8c2bd1a16a2327635c7a6e862f726e6；HEAD 47894fde8（基线之上 2 个提交，全部为 notes + tasks.md 注记）
- 判定时间：2026-12-17 16:0x CST

## R1 spec 一致性（MUST block）— 根治项零实施

| proposal 条目 | 现场实测 | 结论 |
|---|---|---|
| What Changes #2：nodeSelector 单节点钉死 → 标签选择器 + 两节点容忍 | `kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'` → `{"kubernetes.io/hostname":"cheap-7"}`（rc=0）；fd-infra-deploy `all-services/prod/platform.yaml:63-64` 仍 `nodeSelector: kubernetes.io/hostname: cheap-7`（该仓 lane-hi-reader-probes @ c71b4625） | 未实施 |
| 判据 1：cheap-7 taint 时仍能调度到其他节点 | `kubectl get nodes -l kubernetes.io/hostname=cheap-7` → 仅 1 行；对照组 `-l fd-role=platform-host` → cheap-5、cheap-8 两节点可用但不在 selector 内 ⇒ 结构性不可能 | 未成立 |
| 判据 2：公网面 502→200 | 当刻 `curl https://platform.finddatatech.cloud/` → 200（0.224s）、`/api/config` → 200（0.173s）；但 pod 仍在 cheap-7（`platform-7f58ccbd99-xdpld` 2/2 Running），是「cheap-7 此刻健康」而非解钉带来的 | 不构成解钉证据 |
| What Changes #3：image-gc 阈值重定（84% 太晚） | `image-gc-cheap7` job 日志原文 `image prune skipped: 84% < 88%`；nodefs 实测 83.5%（avail 5.29G） | 阈值仍 88%，未重定 |
| 关联项 5.1：Caddy 上游随 selector 解钉多活 | `fd-infra-deploy/edge/Caddyfile:406` 仍 `reverse_proxy 100.64.0.14:3100` 单上游 | 未实施 |

- tasks.md 四条任务（:3 1.1 / :6 1.2 / :7 1.3 / :13 5.1）全 `[ ]`——实施岗如实 BLOCKED 未假勾，这一点记正面。
- `git diff 260fb051e..HEAD` 仅 `notes/*` + `tasks.md`（+30/-2），零特性/部署代码改动。
- change 声明 `skip_specs: true`（`.openspec.yaml:4`），无 specs/ 目录；契约 = proposal 判据 + tasks.md。

## R2 判据必须在真实数据上触发（约束①，MUST block）

1. `tasks.yaml:9-11`（taint-cleared）：`kubectl describe node cheap-7 | grep -v 'disk-pressure'`。
   负控（等价输入）：taint 存在时该管道 rc=0（`Taints: node.kubernetes.io/disk-pressure:NoSchedule` 行被滤掉，剩 Name/Role/Unschedulable 行仍输出）；只有「每一行都命中」才 rc=1。真实 describe 永远含非匹配行 ⇒ 永不判红。
2. `tasks.yaml:21-23` / `29-31`（platform-running）：`-l app=platform`。实际 pod 标签是 `app.kubernetes.io/name=platform`；`-l app=platform` 与不存在标签对照逐字同输出 `No resources found in fd-prod namespace.` rc=0 ⇒ 判不了平台状态（第 66 次报）。
3. `tasks.yaml:17-19`（node-selector-unpinned）：kind=command-succeeds，jsonpath 输出钉死值仍 rc=0；tide-regate 因此给 `acceptance: pass` —— 机制性假绿（负例：不存在 deploy 才 rc=1）。

## R3 验证链到真判事环（约束②）— 真判点判红

本仓存在可执行的解钉判据并真跑：

```
node scripts/test-ops-stories.mjs --story us-single-point-freedom --scenario A2
→ fail us-single-point-freedom.A2: 仍有 28 个文件含单一 hostname 固定值（unpin 未完成）  rc=1
node scripts/test-ops-stories.mjs --story us-single-point-freedom --scenario A1
→ fail us-single-point-freedom.A1: 28 个服务仍单值钉死（判词：应不固定单节点）  rc=1
```

## R4 闭环探针与定时读者（约束③）— 缺定时读者

集群侧存在 cell-disk-pressure-reader（*/15）、platform-capability-alerts（*/15）、image-gc-cheap7（*/15）——都是磁盘/能力面，无一断言 nodeSelector 解钉；`test-ops-stories.mjs` 只手动跑、未进 CronJob/CI ⇒ 解钉闭环缺定时读者。

## R5 一个任务一个子项目（约束⑤，结构性 MUST block）

实施面在 fd-infra-deploy 独立仓（`platform.yaml:63-64`），本 change 白名单 `tasks.yaml:18-19` 仅 `openspec/changes/.../tasks.md` 一个文件。任务跨出单一子项目，按约束⑤应拆卡重派到 repo=fd-infra-deploy。

## R6 词汇（CONTEXT.md Language _Avoid_）— PASS

proposal.md / tasks.yaml / tasks.md 对反名清单（实例、租户、sandbox、插件包、智能体、资源库、知识库、文档库、扩展包、bundle、沙箱、悬浮助手、预设、官方包、插件市场、应用商店、资源广场、素材广场）逐词计数均为 0。

## 代码质量（ponytail 纪律）

- **must-fix**：163 轮把流水记录追加进同一 `tasks.md`，文件已 356KB；每轮 diff 约 30 行注记、交付零实质。修法：停写流水账，每轮独立 `notes/<ts>.md`（本轮即按此落）。
- **should-fix**：tasks.yaml 三条判据空心（R2），须改为可判红断言（`.spec.taints` 不含 disk-pressure 且 `DiskPressure=False`；selector 用真标签；nodeSelector 断言为空或含 fd-role）。
- **nice-to-have**：`-l app=platform` 改 `app.kubernetes.io/name=platform`。

## Verifier face

```
node scripts/tide-regate.mjs bl-platform-single-node-unpin--review-verify --role verifier --db /Users/chengsishi/.facet/tide.db
→ verdict unknown, exit 2
  file-whitelist: pass — 2 path(s) outside derived scope (.facet-acp-sessions.json, merge_script.sh，均他轮产物)
  ci: unknown — pushed base 9df405162 cannot stand for judged 260fb051e: parallel rewrite（非祖先）
  acceptance: pass（即 R2 的机制性假绿）
  openspec: pass（skip_specs 声明合法，validate --strict rc=0）
```

CI 结构性 no-run（judged 与 pushed base 非祖先链），本机验不到第 3 关，按纪律记 unknown 不升 pass。

## 解除条件

1. 调度岗按约束⑤拆卡：解钉实施面派到 repo=fd-infra-deploy（独立 worktree 清 UU），先加第二节点 label/affinity 再撤 cheap-7 selector，一次改完。
2. `tasks.yaml` 三条空心判据改为可判红断言（见 should-fix）。
3. `test-ops-stories.mjs us-single-point-freedom.A2` 在真实部署仓上转绿（现 rc=1，28 个钉死文件）。
4. 真机轮做 cheap-7 drain/taint 演练，确认 platform pod 在 cheap-5/8 Running 且 `platform-state-offsite` 恢复。
5. CI 对 judged 提交真跑出绿（当前 pushed base 与本卡判定提交非祖先链）。
