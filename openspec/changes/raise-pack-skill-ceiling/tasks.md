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
- [x] 4.2 部署后 pod 内跑真实 `collectPublishVerdict`（与 `/api/packs/validate` 同一收集器）：200 条技能无聚合报错；4×2Mi 技能返回 `skills_aggregate_too_large`。
- [x] 4.3 pod 内用真实 `materializeAcpWorkspace` 以 200 条 `descriptor.skills` 物化：产出 200 个 `SKILL.md`（layout=claude-code）。未走完整 cell 安装流（物化循环与条数无关，签名路径已覆盖）。
- [x] 4.4 存量基线：pod 内 `/data/data/packs.db` 全量 `pack_versions` 最大技能合计 2183 字符（1 技能），远低于 6Mi；公开 API 被 401 挡住，未取线上 facet 市场的全量。

## 5. 出片与上线

- [x] 5.1 公开出片仓出 `sha-0cafcf0` → relay 到 ccr → fd-infra-deploy 四份 platform-core 同片 → ArgoCD 对齐；四 deploy 均 1/1 ready，pod 内复核 maxSkills=200/聚合闸。
