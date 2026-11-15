# Tasks: bind-snapshot-skip-knobs

## 1. 让开关真的绑上

- [x] 1.1 `ci.yml` 的 publish-surface 步骤改设 `SNAPSHOT_SKIP_LINEAGE_CHECK`（保留 `SNAPSHOT_SKIP_LINE_CHECK` 并注明各自覆盖哪一道），注释写明「CI 无集群 ⇒ 谱系闸在此不具判定条件，不是通过」
- [x] 1.2 `scripts/test-snapshot-build-info.mjs` 三个开关都设（含 `FRESHNESS`：本机落后 origin/main 两分钟就会红，而它量的是 BUILD-INFO 契约）；头部注释改成三件事各自为什么跳过
- [x] 1.3 `make-public-snapshot.mjs` 跳谱系闸时打一行 `lineage   ⊘ 跳过：<开关> —— 不比对「线上在跑什么」`；`--allow-lineage-regression` 走同一条可见通道

## 2. 让「开关绑不上」变成红

- [x] 2.1 新增 `scripts/test-snapshot-skip-knobs.mjs`：设集 ⊆ 读集判定；失败时两侧都点名；人口为零（读集空或设点 <3）也判失败
- [x] 2.2 `--self-test` 两臂：正确配对通过；`SNAPSHOT_SKIP_LINEAGE_CHECKS`（多一个 s）必红。**同时把它的盲区钉成断言**：设「合法但错误」的那个名字（本次真因 `LINE` vs `LINEAGE`）静态查不出来——那一半只能靠 2.3 的行为断言
- [x] 2.3 `test-snapshot-build-info.mjs` 断言 stdout 里有那行 `lineage   ⊘`（开关绑上的行为证据，不只是名字相等）
- [x] 2.4 **写这条闸时自己先踩了一次人口丢失**：`setSites` 每行只取第一个匹配，于是同一行两个开关只记一个、4 处设点只看到 3 处还打绿。改成 `matchAll` 全取，并把「已知至少 4 处」写成硬下限

## 3. 验证

- [x] 3.1 本机：新闸 2/2 绿、`test-snapshot-build-info.mjs` 1/1 绿（导出器真跑一遍：`lineage ⊘` 行在、forbidden-pattern 干净）
- [x] 3.2 红证两臂（**订正原任务写法**：把 ci.yml 改回旧名并不会被静态闸点名——两个名字都合法，这正是本次缺陷的形状）：
  - 静态：临时加一行 `SNAPSHOT_SKIP_LINEAGE_CHECKS: "1"` ⇒ 闸点名 `.github/workflows/ci.yml:323 设了 … 导出器不读这个名字`，复原后无差异
  - 行为：只设旧名字跑导出器 ⇒ **EXIT=2** + `✗ 谱系判不出，切片被拒（判不出不是通过）`（与 CI 那 55 秒逐字相同）；设对名字 ⇒ **EXIT=0** + 一行 `lineage   ⊘ 跳过：SNAPSHOT_SKIP_LINEAGE_CHECK=1`
- [x] 3.2b 与并发会话撞车一次，记下来：跳过谱系闸之后这道扫描的下一个红是
  `docs/served-agent-connector-access.md:135` 写了私有仓名。我先把文档措辞改成中性说法（`e773f79ef`），
  而 gitee/main 上另一会话给同一处**加了 SCRUBS 规则**（`fd-infra-deploy` → `the deploy repo`，期望 1 次）
  ⇒ 合并后我的改字让那条规则匹配 0 次，导出实测 `✗ scrub rot … expected 1×`。
  **保留上游那条路**（文档是内部证据、仓库名要精确；脱敏是导出期的事），本笔把文档恢复成与 gitee/main 逐字节相同。
  随后导出全绿：`scrubbed 35/38 file(s)` / `scan ✓ no forbidden patterns across 2671 text files` / 快照里 1 处已脱敏

- [ ] 3.3 真 CI 一轮：`lint → …` 作业越过 55 秒那道，lint/typecheck/locales/build 真的跑起来；`unit (shard 7/8)` 转绿
- [ ] 3.4 `openspec validate bind-snapshot-skip-knobs --strict` 绿后归档（先备份 specs）；归档后 `release-line-hygiene --strict` 复核

