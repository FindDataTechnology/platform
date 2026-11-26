# Spec Delta

## Purpose

补一条既缺又伤了人的约束：一个用户的画面上，同一个 registry 名的服务只应被合成一次。缺它导致
的真实后果是「一个服务 compose 两份、工具名分叉、技能引用对不上其中一份」（2026-11-25 实测）。

## ADDED Requirements

### Requirement: 同名服务在同一 profile 中只合成一次

一份生成的 profile SHALL 对同一个 registry 名最多包含一个 server 行。当本地基线与包安装行
指向同一个服务时，合成 SHALL 只保留一行，且其 `serverName` SHALL 等于工具命名契约里的名字
（即技能文本与 `tool-surface.json` 使用的那个），使 `mcp__<name>__<tool>` 在客户端侧只有一种拼法。

#### Scenario: 基线与包行同名时只留一行

- **WHEN** 一个 cell 的本地基线与一个已安装包都指向同一个 registry 服务
- **THEN** 生成的 profile 只含一个 server 行
- **AND THEN** 该行的 `serverName` 与工具命名契约一致

#### Scenario: 工具名只有一种拼法

- **WHEN** 客户端列出该服务的工具
- **THEN** 每个工具只以 `mcp__<契约名>__<leaf>` 出现一次
- **AND THEN** 不出现第二个前缀指向同一服务

## MODIFIED Requirements

### Requirement: Full mode narrows pack-referenced servers to their declared union

In full mode, for each MCP server referenced by one or more installed packs, the runtime SHALL expose the union of those packs' effective tool allowlists for that server, intersected with any operator-declared tool face for that server (the operator face is an upper bound — see "操作员声明的 per-server 工具面上界"). A server referenced by no installed pack and carrying no operator face SHALL keep its complete tool surface, exactly as before this change; a server carrying an operator face but referenced by no pack SHALL expose exactly the operator face. A server referenced by any pack that declares `fullSurface` — or by any pack reference that carries no tool declaration at all — SHALL keep its complete tool surface up to the operator face (an absent declaration contributes the full surface to the union, never an empty set; the operator face then caps it).

The union SHALL be computed per registry service, not per composed `serverName`: two references to the same service under different local names contribute to one union, against one composed row. The composition SHALL emit that row once (see "同名服务在同一 profile 中只合成一次").

The union SHALL be recomputed at every composition from the installed pack manifests and the operator declarations — never persisted as a materialized allowlist — so installing, upgrading, or uninstalling a pack re-derives the full-mode surface without further action. When no pack is installed and no operator face applies, full mode SHALL compose with no filter at all, byte-identical to the pre-change behavior.

#### Scenario: Union of two packs narrows a shared server

- **WHEN** two installed packs both reference `fd-quant`, declaring 6 and 9 tools respectively
- **THEN** full mode exposes exactly the union of those tool sets for `fd-quant`, and nothing outside it

#### Scenario: Uninstalling the last referencing pack lifts the filter

- **WHEN** the last installed pack referencing `fd-quant` is uninstalled and `fd-quant` carries no operator face
- **THEN** the next composition exposes `fd-quant`'s complete tool surface

#### Scenario: Uninstalling the last referencing pack leaves the operator face

- **WHEN** the last installed pack referencing a server is uninstalled and the server carries an operator face
- **THEN** the next composition exposes exactly the operator face for that server

#### Scenario: No packs installed composes unfiltered

- **WHEN** the cell has no installed packs and no operator face applies to any installed server
- **THEN** full mode writes no tool filter and the composed runtime matches the pre-change behavior

#### Scenario: 同名异写不产生两行

- **WHEN** 两个引用以不同本地名指向同一个 registry 服务
- **THEN** 合成结果只有一个该服务的 server 行
- **AND THEN** 其工具集是两个引用声明集合的并集（受操作员上界约束）

#### Scenario: Unreferenced servers keep their full surface

- **WHEN** the user installed an MCP server directly, no installed pack references it, and it carries no operator face
- **THEN** full mode exposes that server's complete tool surface

#### Scenario: An undeclared reference contributes the full surface

- **WHEN** an installed pack references `fd-quant` with no tool declaration while another declares 6 tools
- **THEN** full mode exposes all 50 tools of `fd-quant`, not the 6-tool union — an absent declaration never narrows
