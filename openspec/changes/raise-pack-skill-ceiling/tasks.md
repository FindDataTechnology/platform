# Tasks

## 1. 代码

- [x] 1.1 `lib/pack-manifest.js`：`PACK_LIMITS.maxSkills` 默认 10 → 200；改写紧邻注释，说明条数是市场策略、体积由 pack 级聚合闸负责，并保留 `PACK_MAX_SKILLS` 覆盖语义。
- [x] 1.2 `lib/pack-manifest.js`：新增固定上限 `maxSkillPackChars = 6 * 1024 * 1024`（放 `PACK_LIMITS`，**不**进 `LIMIT_ENV`），并导出纯函数 `skillAggregateChars(manifest)` —— 对每个技能条目按现有口径（正文 + `files` 各文本 + `frontmatter`）求和，口径与 `validateSkillFiles` 一致，不另写一遍。
- [x] 1.3 `gateway/pack-publish-gates.js`：`collectPublishVerdict` 增加一项 pack 级判定，超限时 push `{ stage: "structural", status: 400, body: { error, code: "skills_aggregate_too_large", ... } }`，报错点名总字符数与上限；`shortCircuit` 行为与其它门一致。安装路径（`validatePackManifest`）不新增判定。

## 2. 测试（红绿对照，只跑受影响文件）

- [x] 2.1 `scripts/test-pack-validate.mjs`：默认上限断言 10 → 200；新增 200 条技能收、201 条拒；`packLimits({ PACK_MAX_SKILLS: "12" }).maxSkills === 12` 保留；`skillAggregateChars` 对 body/files/frontmatter 的求和口径单测。
- [x] 2.2 `scripts/test-pack-validate.mjs`（路由级，复用同一 `boot()`）：`collectPublishVerdict` 对「每条合规、合计超 6 Mi 字符」的 manifest 返回 `skills_aggregate_too_large`；合计未超时不出该项；`/api/packs/validate` 同一判定可见。
- [x] 2.3 回归：安装路径（`lib/adoption.js` 校验）对「合计超聚合限但曾按旧规则发布」的 manifest 不新增拒绝 —— 用一份合计超限、逐条合规的 manifest 断言形状校验为空。

## 3. 文档与规格

- [x] 3.1 仓外 `~/.claude/skills/facet-pack-builder/SKILL.md` 限制表与 `references/suite-schema.md` 的「≤10」改为 200，并注明体积聚合闸。
- [ ] 3.2 归档时同步（本 CLI 无 sync 子命令，`openspec archive` 会更新主 specs），确认 `agent-cluster-core` 与 `pack-marketplace` 两份 delta 完整落地、未吞原有 scenario。

## 4. 验证（真数据、真落点）

- [x] 4.1 本地受影响单文件测试全绿：`node --test scripts/test-pack-validate.mjs scripts/test-agent-studio-validate.mjs`。
- [ ] 4.2 用 200 条技能的 manifest 调部署后的 `POST /api/packs/validate` 与真实发布，确认接受、落库、版本可读。
- [ ] 4.3 在 cell 安装该 pack，部署一个不声明 `resources.skills` 的 agent，读部署描述符并确认物化 200 条技能（ACP 布局 200 个 `SKILL.md`；dsh 路径技能清单 200 条）。
- [ ] 4.4 对现网最大的一个 pack 调 `/api/packs/validate`，确认聚合闸不误伤存量；记录合计字符数作为基线。

## 5. 出片与上线

- [ ] 5.1 按 `paas-release` 出 platform 镜像，`fd-infra-deploy` bump tag，ArgoCD 同步，pod 内复核 `/api/packs/validate` 行为与镜像 sha。
