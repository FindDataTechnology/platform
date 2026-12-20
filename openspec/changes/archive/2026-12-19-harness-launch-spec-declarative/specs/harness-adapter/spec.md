# Spec Delta: harness-adapter

## ADDED Requirements

### Requirement: 本地 ACP spawn spec 是 catalog 声明的纯函数

本地 ACP spawn spec 解析（`catalogRowFor` / `availableLocalHarnesses` / `localAcpSpawnSpec`）SHALL 只读 `lib/harness-catalog.json` 的声明字段（`id`、`aliases`、`execute.adapter`、`execute.names`、`execute.acpArgs`、`execute.acpEnv`、`execute.launch`）。实现文件 MUST NOT 含按 harness 名字的分支，也 MUST NOT 保留按家写死的入口表、模型别名表或别名表。既有 doubao / codex 的同一组入参下，command / args / env SHALL 与改造前逐字节一致。

#### Scenario: 按名分支闸

- **WHEN** 对 `server/acp-local-harnesses.js` 跑按名分支字面量闸（`row.id ===` / `harness ===` 等）
- **THEN** 命中 0 行（负例基线：2026-12-19 文件命中 2 处 doubao / codex 分支与 3 张按家表，闸能红）

#### Scenario: 既有行为逐字节零回归

- **WHEN** 以同一组 `{cwd, model, effort, permissionMode}` 调 `localAcpSpawnSpec("doubao" | "codex", …)`
- **THEN** 返回的 command / args / env 与改造前基线快照逐字节一致

#### Scenario: 别名与入口只来自声明

- **WHEN** 调 `catalogRowFor("acp")` 或 `catalogRowFor("claude")`
- **THEN** 解析到 `claude-code`（`claude-code.aliases` 声明含 `acp` / `claude`），不依赖代码里的别名表

### Requirement: launch 入口探测与模板展开顺序固定

`resolveEntrypoint` SHALL 先按序试 `execute.launch.bins`（`~/` 展开），再走 `execute.names` 的 PATH 探测；全空时 SHALL 返回 null。`argTemplates` 的展开顺序 SHALL 固定为 `cwd → permissionBypass → model → effort`（接在 `acpArgs` 之后）；语义值缺失且无默认值时，对应模板 MUST 跳过。

#### Scenario: launch.bins 先于 PATH

- **WHEN** 一条记录同时声明 `launch.bins`（存在）与 `names`（PATH 上有同名二进制）
- **THEN** `localAcpSpawnSpec()` 的 command 取 `launch.bins` 展开后的绝对路径

#### Scenario: 无值不展开、无模板不追加

- **WHEN** 一条记录声明了 `argTemplates.model` 但本次调用无 model 且无 `defaultModel`
- **THEN** 该模板被跳过；一条记录未声明某语义模板时，任何调用都不会追加对应 flag（未声明 `launch` 的旧记录 args 仅等于 `acpArgs`）