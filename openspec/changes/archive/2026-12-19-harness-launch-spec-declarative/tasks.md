# 任务：harness-launch-spec-declarative

- [ ] 1.1 catalog `execute.launch` 声明 + `validateHarnessCatalog` 校验
  - `lib/harness-catalog.json`：doubao 加 `launch`（bins / modelAliases / defaultModel / defaultEffort / argTemplates cwd·model·effort）；codex 加 `launch.argTemplates.model = ["-c","model={modelJson}"]`；`claude-code.aliases` 补 `acp`
  - `lib/harness-catalog.js`：`validateHarnessCatalog` 增加 launch 封闭键/路径/占位符/acp-only 校验，报错点名 harness id
  - `lib/harness-catalog.test.js`：坏声明各形态被拒 + 现有 catalog 全绿
- [ ] 1.2 `server/acp-local-harnesses.js` 纯声明派生（去按名分支）
  - 删 `INSTALL_PATHS` / `DOUBAO_MODEL_ALIASES` / `CATALOG_ALIASES` 与 `row.id === "doubao"` / `"codex"` 分支
  - `resolveEntrypoint`：`launch.bins`（`~` 展开）→ `execute.names` PATH；`localAcpSpawnSpec`：按 `cwd → permissionBypass → model → effort` 展开 `argTemplates`
  - 新建 `test/harness-launch-spec.test.mjs`：按名分支闸（0 命中）、doubao/codex 6 组入参逐字节快照、fixture-acp 合成声明零代码接入
  - 消费方回归闸（并入本卡验收）：`node scripts/check-tide-usage-matrix.mjs`（availableLocalHarnesses 推导集合仍全绿）+ harness 名归一/路由/拒绝/文档事实相关既有测试回归
- [ ] 2.1 审核（`npx openspec validate harness-launch-spec-declarative --strict`）
- [ ] 3.1 验证：全部验收命令全绿