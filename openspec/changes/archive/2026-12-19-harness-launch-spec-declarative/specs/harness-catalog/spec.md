# Spec Delta: harness-catalog

## ADDED Requirements

### Requirement: ACP 启动规格由 execute.launch 声明

每条 `execute.adapter: "acp"` 的 harness 记录 SHALL 能用 `execute.launch` 声明它的本地启动规格：入口候选 `bins`（绝对或 `~/` 路径）、`modelAliases`、`defaultModel`、`defaultEffort`、`argTemplates`（封闭词表 `cwd` / `permissionBypass` / `model` / `effort`；占位符 `{cwd}` / `{model}` / `{modelJson}` / `{effort}`）。本地 spawn spec 的 argv/env SHALL 只由该声明与 `execute.acpArgs` / `execute.acpEnv` 派生；消费代码 MUST NOT 含按 harness 名字的分支或按家写死的入口表 / 模型别名表。`validateHarnessCatalog` SHALL 拒绝坏声明（非 acp 记录带 `launch`、未知键、非法路径、空 token、模板缺必需占位符）并点名 harness id。

#### Scenario: 坏 launch 声明被校验器拒绝

- **WHEN** 一条记录声明未知 `argTemplates` 键、空 token、模板缺占位符，或 `execute.adapter` 不是 `acp` 却带 `launch`
- **THEN** `validateHarnessCatalog` 返回非空 errors 并点名该 harness id

#### Scenario: 未声明 launch 的 ACP 记录仍合法

- **WHEN** 一条既有 ACP 记录只有 `acpArgs` / `acpEnv` / `names` 而无 `launch`
- **THEN** 校验通过，启动规格退化为 `acpArgs` + PATH 入口探测，不报错也不注入额外 flag

#### Scenario: 合成声明零代码接入

- **WHEN** catalog 追加一条纯声明的合成 ACP harness（无任何源码改动，入口文件存在）
- **THEN** 它出现在 `availableLocalHarnesses()` 里，且 `localAcpSpawnSpec()` 按 `argTemplates` 拼出 argv/env