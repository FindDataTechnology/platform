stories: [us-tide-public-surface-fresh]
---

# Proposal: tide-public-surface-sync — README 与能力域跟上当前机制

> 用户 2026-12-17 点问：「tide 现在的 github 文档和 facet 的领域页面等有吗」——
> 实测：README 质量好在但 **pushedAt=2026-12-10**（落后一周，今晚五个机制改进全不在）；
> capability-domains 的 12 域里 **tide 没有独立位置**。

## Why（实测）

1. `github.com/FindDataTechnology/facet-tide`：PUBLIC、125KB、README.md +
   README.zh-CN.md 双语，内容有定位/流程图/Why/peer 关系/quick start——
   **质量高**。但 `pushedAt: 2026-12-10`，此后落地的机制一个都没写进去：
   - CI 分层（`ci-path-tiered-gates`：data 档不跑全量）
   - 可视化证据闸（`verify-evidence-required`：UI 交付必须带截图判据）
   - 失败七族阶梯与耗尽具名（`tide-dispatch-resilience` 1.1/1.2）
   - priority 重建保留（`preserve-card-priority-on-recreate`）
   - 僵尸 runner 活性复核（`fix-inflight-guard-liveness`）
   - 孤儿测试闸（`fix-incomplete-rescue-orphan-tests`）
2. `site-plaza/capability-domains.json` 12 域：`yizuo-cluster`（壹座·集群编排与团队）
   是最接近的，但 tide 有自己的独立 npm 包（`@finddatatechnology/facet-tide`）、
   独立开源仓、独立 CLI——**12 域里无 slug**，外部用户从领域页发现不了它。

## What Changes

1. **facet-tide 仓的 README.md + README.zh-CN.md 同步**（Cross-repo，写入口
   GitHub）：新增「Mechanisms」一节，六项机制各给「名字 + 一句话 + 在哪个命令/
   文件体现」；更新命令表（`tide prioritize`、`tide drive` 的分档、`tide flow` 若在）。
   双语同步（zh 版逐条对应，不机翻痕迹）。
2. **capability-domains 增 tide 面**：`site-plaza/capability-domains.json` 加
   `tide-orchestration`（cluster=`collaborate` 或新 cluster，labels 五语与现有
   条目同形），`entry` 指向 facet-tide 仓与 npm 包。`site-plaza/` 是产线
   （gateway 的 domain-faces 管线），本 change 只改数据 + 跑 `domain-catalog`
   刷新，**不手改生成物**。
3. **不做**：不改 facet 的主 README（tide 是 peer，不在 facet 里讲）；不改
   12 域的既有条目。

## 判据（带负例）

1. **README 覆盖**：`grep` 六项机制名在 facet-tide README（主仓 `README.md` 与
   `README.zh-CN.md` 都要）→ 全中；负例：删任一项 → 该判据点名缺哪项。
2. **双语同步**：README.md 与 README.zh-CN.md 的章节标题集合一致（脚本对比
   `^## ` 集合），不一致即红。
3. **领域页**：`capability-domains.json` 有 `tide-orchestration` 条目且 labels
   含五语；`scripts/check-domain-faces`（若存在）或 domain-catalog 刷新后
   `tools/domain-catalog.json` 出现该 slug。
4. **真值一致**：README 的机制描述与 main 的实际代码状态一致——每项机制的
   grep 锚点（如 `ci-tiered-plan`、`verify-evidence`、`dispatch-ladder`）在
   主仓存在；不存在则 README 不许写它。
