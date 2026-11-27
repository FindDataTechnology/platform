# Design

## Context

见 proposal.md「Why」。要点只有三条：写入口在 Gitee、CI 只能跑 GitHub 公开仓、两者之间没有自动同步（那个钩子从来不存在）。2026-11-23 已把同步补上（`paas_ci_mirror_sync.sh` + launchd），所以**现状是自洽可用的**；本 change 讨论的是要不要把方向倒过来。

## Goals / Non-Goals

**Goals:**

- 让「写入口」「CI 跑场」「只读备份」三个角色各自唯一且命名清楚。
- 任何形态下，CI 判旧代码都必须可见（已有 `check-ci-mirror.mjs` 承担）。
- 把内部文件的归属一次定死，避免再出现「删了才发现只剩一份」。

**Non-Goals:**

- 不动 `fd-infra-deploy` / ArgoCD 的读取面（那是另一条已收口的线）。
- 不讨论别的产品仓的仓名规范化。
- 不顺手清理 762 份 archive 的内容。

## Decisions

### D1：三个方案并列，由用户选，本 design 不预设

内部文件（75 条 `EXCLUDE_PATHS` + `openspec/changes/archive/` 4,265 文件）必须有家，这是硬约束。三条路已在 proposal 的表格里；D2–D4 分别说清代价。

### D2：方案 A（platform + 私有内部仓）——推荐

写入口 = 新建的私有仓（或 `platform` 的私有孪生），内部文件平移到同名的 `*-internal` 仓或并入 `fd-infra-deploy`；CI 仍跑 `platform`，由 `make-public-snapshot` 从写入口裁剪。

- 理由：`fd-infra-deploy` 已经是「私有内部 + GitHub 写 + Gitee 镜像」这套模式的现成实现（`tools/mirror_to_gitee.sh`），照抄即可，不发明新机制。
- 代价：GitHub 上仍是两个仓（一个私有写入口 + 一个公开跑场），但**只有一个是写入口** —— 用户要的「只留一个可写仓」成立。
- 关键校验：私有仓的 Actions 仍然是死的（账单），所以 CI 不能跟着搬过去；写入口私有不影响 CI。

### D3：方案 B（只留 platform，内部文件冻结在 Gitee 只读归档）

- 听起来最干净，实际是把 `DEPLOY.md`、`registry-maintenance.md`（7,000+ 行运维台账）、762 份变更档案一起冻结。**运维台账是活文档**，冻结等于放弃它。
- 只有在用户确认「这批内部文档不再需要迭代」时才可选。

### D4：方案 C（全部脱敏进 platform）

- 131 个 archive 文件含内网 IP / 节点名，需逐条改写；改写后它们与生产事实脱节（档案的价值就在于记录当时的真实地址）。**不建议**，但列出来是因为它是唯一能真正做到「一个仓」的路。

### D5：镜像方向反转的技术形态（方案 A 落地时）

沿用 `fd-infra-deploy` 的已验证形态，不新造：

```
写入口(私有) --push--> GitHub 镜像(公开跑场)  ← ArgoCD/CI 读这
             --push--> Gitee 只读备份        ← 人查询用
```

两条派生都是单向 fast-forward，都不 force。判据统一由 `check-ci-mirror.mjs` 扩展成「两目标都要等于写入口 HEAD」。

### D6：`pre-push` 闸不改判据

现有闸按目标仓**真实可见性**（`gh api .visibility`）判，而不是按仓名后缀 —— 这个设计在方向反转后依然正确，不需要改动。本轮我一度想「顺手强化」它，验证时发现那段 MODIFIED 只是重述既有行为，已撤回。

## Risks / Trade-offs

- **写入口搬到私有仓后，CI 与写入口不在同一个仓**：「点开 PR 看 CI」这类体验会退化（PR 在私有仓，CI 在公开仓）。缓解：`platform` 的提交消息始终带 `snapshot: paas <sha>`，可从 CI 结果反查写入口提交。
- **方向反转期间两边都可能在写**：必须有一个「冻结窗口」，期间只允许写入口推送。否则派生会 force 掉别人的提交（`fd-infra-deploy` 2026-11-13 栽过：一个推上去、另一个被拒，退出码只反映整体失败）。
- **`platform` 的 61 个提交历史会被重写一次**（换基线），下游任何按 sha 引用的地方（部署清单的 `sha-cc266d0` 这类）要重新对齐。
- **用户偏好与实际约束的张力**：用户要「一个仓」，而 CI 与内部文件这两个约束各自要求不同的可见性。本 design 的立场是：**「一个可写仓」可实现，「物理上只有一个仓」在现有 CI 计费条件下不可实现**，并把这一点写进 proposal 而不是回避。

## Migration Plan

1. 用户选定 A/B/C 之一。
2. 冻结窗口开始：所有会话停止向 `gitee/fd-craw-private` 推送。
3. 按方案搬内部文件、建立新写入口、反转 remote。
4. 派生链改向，`check-ci-mirror.mjs` 扩成两目标检查。
5. 解冻；旧位置转为只读（Gitee 设保护分支 / 或归档）。
6. 回滚：remote 指回旧写入口即可，派生链无状态。

## Open Questions

- 新的私有写入口叫什么？（`paas` / `paas-private` / 沿用 `fd-craw-private` 这个名字新建）
- Gitee 那边的「只读」怎么实现：Gitee 免费版是否支持分支保护？（若不支持，只能靠纪律 + 推送前检查）

## 2026-11-27 决定：方案 A 的变体（写入口搬 GitHub 私有仓，内部文件并入 fd-infra-deploy）

用户授权「调研清楚自主决定」。决定如下，**不新建第三个仓**。

### 事实（2026-11-27 实测，不是推断）

- **私有仓 Actions 确实是死的**：`fd-infra-deploy` 的 `mirror-to-gitee` workflow 最近两次都是
  `completed/failure`，且 `gh api .../jobs` 返回 `steps: []`——job 根本没启动（账单挡死）。
  `fleet-packs` 同理。**所以 CI 跑场必须留在公开的 `platform`，D2 的判断成立。**
- **`fd-infra-deploy` 已经是这套模式的现成实现**：GitHub **私有**仓 + 双 remote
  （`github` + `gitee`），并在 GitHub 侧跑 `mirror-to-gitee`。它就是「私有写入口 + GitHub 写 + Gitee 镜像」。
- **archive 的敏感面比 proposal 估的小**：proposal 说「131 个文件含内网 IP/节点名」。实测
  （`openspec/changes/archive/` 4483 个文件正则扫描）：**69 个文件命中**，且全是
  `cheap-4..8` 节点名（85 处）与 `100.64.0.x` mesh 内网 IP（66 处）；**零私钥、零真 key**。
  mesh IP 从公网不可达（`curl 100.64.0.3` 超时）。这是主机名/私有网地址，不是凭据。

### 决定：A（不新建仓）

```
写代码   GitHub 私有仓（新建 paas-private 或复用 fd-craw-private 名）  ← 唯一写入口
   │  push（fast-forward）
   ▼
GitHub 公开 platform（CI 跑场）              ← 现有 make-public-snapshot 裁出
   │  派生
   ▼
Gitee 只读备份                              ← 人查询用
```

- **内部文件的家**：并入已存在的 `fd-infra-deploy`（不建第三个仓，符合「尽量少仓」），
  或在新私有写入口里以 `*.internal/` 目录承载，由 `make-public-snapshot` 的 `EXCLUDE_PATHS` 排除。
  再讨论期间不动工作树。
- **为什么不是 B**：冻结 `DEPLOY.md` / 7000 行运维台账 = 放弃活文档，不可接受。
- **为什么不是 C**：需要逐条改写 69 个引用 mesh 内网地址的**历史档案**，而档案的价值正是
  「记录当时的真实地址」——改写后与生产事实脱节，档案失效。

### 关键风险与缓解

- **方向反转期间两边都可能在写** → 必须先有冻结窗口（proposal Risks 已写）。本机当前
  `git worktree list` 只剩 main + 一个 locked tmp，是**做迁移的好时机**，但仍有未提交改动要协调。
- **platform 的 61 个提交历史会被重写一次**（换基线）→ 下游按 sha 引用的部署清单
  （`sha-cc266d0` 这类）要重新对齐；`fd-infra-deploy/all-services/prod/platform.yaml` 的
  「源 paas <sha>」注释要指向新写入口真实提交。
- **`make-public-snapshot --stack` 模式禁止删文件**（记忆纪律）：有意删除先在公开仓单独 `git rm+push`。

### 不做的事（本轮）

不实际执行搬迁（要冻结窗口 + 跨会话协调，且本机仍有未提交改动）。本决定只把方案定死、
把事实核清，执行留给一个专门的冻结窗口。**1.1 从「待用户选」变为「已定为 A」**。
