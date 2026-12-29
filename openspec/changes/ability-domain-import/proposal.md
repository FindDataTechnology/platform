# Change: ability-domain-import

## Why

`web/public/domains.json` 已声明 7 个领域共 33 个能力（abilities），但版本化 registry 里只有少量手工试点 ability，其余领域仍只有展示层声明或 pack 内嵌能力，无法享受独立版本化维护与无感更新。需要一条可复跑、诚实报缺口的迁移管线，把领域声明转换为可校验、可发布的 `ability/1` manifest，并按来源 packId 生成 `abilityRefs` 绑定清单。

## What Changes

1. 新增 `scripts/ability-domain-import.mjs`（可执行 ESM）：
   - 读取 `--domains <path>`（默认 `web/public/domains.json`）中每个 domain 的 `abilities[]`，以及 `objects/skills-catalog.json` 的技能/MCP 元数据。
   - 从 `--skills-dir <dir>`（可多次/可用 `FACET_ABILITY_SKILLS_DIRS` 冒号分隔）定位 `<skill>/SKILL.md`；也可通过 `--base-url` 从 Facet API `GET /api/skills-catalog/:name/content` 取内容（可选 `--token`）。只接受非空内容，不生成占位 skill。
   - 对每个声明能力生成确定性 manifest：`schema:"ability/1"`、`id/name/description` 来自 domains.json（`name=label`、`description=description`）、`owner:"finddata/<domainId>"`、`domain:<domainId>`、`version` 默认 `1.0.0`（支持 `--version`）、`contract` 包含 `input/output/boundary/verifiers` 的诚实描述（output=description，boundary 注明迁移自 domains.json，verifiers 空数组）、`skills` 带实际 content、`mcpServers` 由所用 skill 的 catalog `mcpServers`/`mcpToolsByServer` 聚合为 `{ registryName, allowTools }`（去重，不标 required）、`permissions: []`。
   - 生成迁移报告 `--report <file>`（或被 stdout JSON 覆盖）：`schema:"ability-import-report/1"`、totals（declared/ready/blocked、missingSkills）、逐项 `{ id, domain, version, status: "ready"|"blocked", missingSkills, skills, mcpServers, digest? }`，以及 `packBindings: { [packId]: { pack, abilityRefs: [{ id, range: "*" }] } }` 供后续写回 pack manifest。
   - 支持 `--out <file>` 输出 ready manifests 数组（不改变 store）；`--apply` 时通过 HTTP `POST <base-url>/api/abilities` 逐项发布 ready manifest（带 `x-facet-token`/`x-facet-user` 时透传），发布前 `GET /api/abilities/:id` 检查同版本已存在则跳过（幂等）；blocked 项绝不发布；输出应用摘要。
   - 脚本不读取本机生产凭据；默认 dry-run 无副作用；任一步失败以非零退出并给出明确错误。
2. 用单元/集成测试 `scripts/test-ability-domain-import.mjs`（或 `scripts/ability-domain-import.test.mjs`）覆盖：全部技能齐全 → ready + manifest 可过 `validateAbilityManifest`；缺一个技能 → blocked 且 `--apply` 不发布；MCP 聚合去重与 allowTools 合并；报告 packBindings 聚合正确；HTTP apply 幂等（用本地 stub server，不触网）。
3. 更新 `docs/ability-layer.md` 增加“领域 ability 导入”章节，说明命令、输入、报告字段、诚实边界（缺 skill 报 blocked，不造占位内容）。
4. 本机实跑一次 `node scripts/ability-domain-import.mjs --skills-dir "$HOME/finddata/fd-vertical-packs/skills" --report /tmp/ability-domain-import-report.json`（环境有该目录时）并在任务/交付说明记录 totals（缺技能项如实 blocked，不伪造 ready）。

## Non-goals

- 不直接修改 `web/public/domains.json` 或 pack 数据库；`packBindings` 仅生成建议清单，写回 pack 仍走现有 pack 发布流程；
- 不生成占位 skill 内容，不标记任何 `required` MCP；
- 不部署线上。

## Impact

- 新增 `scripts/ability-domain-import.mjs`、测试脚本
- `docs/ability-layer.md`
- 不改 kernel/store 核心模型（使用现有 `ability/1` 校验与 `POST /api/abilities`）。