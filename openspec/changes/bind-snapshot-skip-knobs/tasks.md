# Tasks: bind-snapshot-skip-knobs

## 1. 让开关真的绑上

- [ ] 1.1 `ci.yml` 的 publish-surface 步骤改设 `SNAPSHOT_SKIP_LINEAGE_CHECK`（保留 `SNAPSHOT_SKIP_LINE_CHECK` 并注明各自覆盖哪一道），注释写明「CI 无集群 ⇒ 谱系闸在此不具判定条件，不是通过」
- [ ] 1.2 `scripts/test-snapshot-build-info.mjs` 两个开关都设；头部注释从「gitleaks 与 release-line 闸都跳过」改成三件事各自为什么跳过
- [ ] 1.3 `make-public-snapshot.mjs` 跳谱系闸时打一行 `lineage   ⊘ …`，点名开关/flag 与「没比对什么」；`--allow-lineage-regression` 走同一条可见通道

## 2. 让「开关绑不上」变成红

- [ ] 2.1 新增 `scripts/test-snapshot-skip-knobs.mjs`：读集 ⊆ 设集判定；失败时两侧都点名；人口为零（读集空或设点 <2）也判失败
- [ ] 2.2 `--self-test` 两臂：正确配对通过；`LINE`/`LINEAGE` 那对名字必红（红证用夹具，不依赖真文件被改坏）
- [ ] 2.3 `test-snapshot-build-info.mjs` 断言 stdout 里有那行 `lineage   ⊘`（开关绑上的行为证据，不只是名字相等）

## 3. 验证

- [ ] 3.1 本机跑新闸 + `test-snapshot-build-info.mjs` + `test-check-release-lines.mjs` 全绿
- [ ] 3.2 红证：把 `ci.yml` 那行临时改回旧名，新闸必须点名它（改完复原，用 `git show HEAD:` 取原文）
- [ ] 3.3 真 CI 一轮：`lint → …` 作业越过 55 秒那道，lint/typecheck/locales/build 真的跑起来；`unit (shard 7/8)` 转绿
- [ ] 3.4 `openspec validate bind-snapshot-skip-knobs --strict` 绿后归档（先备份 specs）；归档后 `release-line-hygiene --strict` 复核
