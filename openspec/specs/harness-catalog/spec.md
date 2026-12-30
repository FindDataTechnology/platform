# harness-catalog Specification

## Purpose
One canonical registry of the AI harnesses the platform installs packs into and executes agents
on, so packs, agents, the CLI, the docs matrix, the runner and the fleet plane all name a harness
the same way and derive their behavior from one record instead of three hardcoded tables.

## Requirements

### Requirement: One canonical catalog defines every harness

The system SHALL maintain one canonical harness catalog: each harness has a stable id plus zero or more facets — an `install` facet (skills directories, native MCP config location, marketplace form, LLM-config write path) and/or an `execute` facet (adapter kind, runner names, layout mapping, capabilities) — with at least one facet. Every consumer — CLI, docs matrix, runner registry, deploy gate, fleet plane — SHALL read it rather than keep a duplicate table.

#### Scenario: A new harness is declared once

- **WHEN** a harness is added to the catalog with both facets
- **THEN** the CLI, the docs matrix, the runner registry and the deploy gate all see it without a second table being edited

#### Scenario: A duplicate table that disagrees fails a test

- **WHEN** any consumer's harness table disagrees with the catalog's ids or paths
- **THEN** a repository test fails naming the disagreement, instead of the surfaces drifting apart silently

### Requirement: Install facets drive the CLI and the docs matrix

For every harness id, the catalog's `install` facet SHALL be the single source for the CLI's
skills directory and native MCP configuration path, and for every cell of the published
client-capability matrix. The matrix SHALL be rendered from the catalog; a hand-typed capability
cell SHALL NOT ship.

#### Scenario: The docs matrix matches the catalog

- **WHEN** the docs view renders the client-capability matrix
- **THEN** each row and cell derives from a catalog record and matches the CLI's actual write path

#### Scenario: The CLI writes the catalog's path

- **WHEN** the CLI installs a pack for a harness id
- **THEN** it writes skills and MCP config to the locations that same catalog record declares

### Requirement: Execute facets drive runner selection and materialization

The runner SHALL resolve a deployment's declared harness through the catalog's `execute` facet:
adapter kind, allowlisted runner names, and the native-layout mapping. A catalog id that has no
`execute` facet SHALL NOT be declarable as a deployment harness. An execute harness whose layout
is unmapped SHALL serve bare — workspace, environment, model — with the unmapped content parts
named in a warning.

The `execute` facet SHALL additionally declare `runtimeKnobs`: the subset of runtime-profile knobs
(`composition` / `toolFace` / `mcpStartup` / `subagents`) that this harness can actually apply.
A knob absent from `runtimeKnobs` SHALL be treated as non-existent on that harness: a runtime
profile whose declared effect needs it SHALL be refused at the publish/deploy gate with a structured
error naming the missing knob, and one that is merely inert SHALL be ignored with a materialization
warning that names it. Consumers SHALL NOT infer a knob set from the adapter kind — the catalog
record is the only source.

#### Scenario: A GUI-only editor is refused as an execution harness

- **WHEN** a pack declares an install-target id with no execute facet as its serving harness
- **THEN** manifest validation or the deploy gate refuses it, naming the missing execute capability

#### Scenario: An unmapped execute harness serves bare

- **WHEN** a declared execute harness has no native-layout mapping and the deployment carries persona or skills
- **THEN** the agent serves with workspace, environment and model, and a warning names each unmapped content part

#### Scenario: A knob the harness lacks is refused or named, never silent

- **WHEN** a runtime profile needs `subagents` on a harness whose `runtimeKnobs` omits it
- **THEN** the gate refuses with a structured error naming `subagents`, and a profile that only needs knobs the harness has proceeds with the inert ones warned

### Requirement: Verified tiers are recorded and pinned to evidence

The catalog SHALL record, for each harness, a verification tier for `install` and for `execute`,
each with its date and evidence and — when not full — a named blocker. The tiers SHALL be sourced
from the end-to-end verification report; a test SHALL fail when the catalog's recorded tier
disagrees with the latest report.

#### Scenario: A stale hand-edit fails a test

- **WHEN** a catalog tier is edited by hand without a matching verification report entry
- **THEN** a test fails naming the harness and the tier that has no evidence

#### Scenario: A blocked harness names its blocker

- **WHEN** a harness cannot reach full verification
- **THEN** its catalog record carries a named blocker, so the matrix shows an honest state rather than a silent downgrade

### Requirement: Every supported harness is proven end-to-end

The end-to-end verification rig SHALL drive every catalog harness whose client can run: install a
public pack into that harness, run a real model turn, require the turn to call a facet MCP tool,
and compare the returned value with an independent direct read (双读数). A harness that cannot
complete this SHALL be reported as a named failing target, never as verified.

#### Scenario: A real turn that calls the tool passes

- **WHEN** the rig runs a turn on a harness and the turn calls a facet MCP tool whose returned value equals the independent read
- **THEN** that harness's `execute` and `install` tiers may be recorded as full for this run

#### Scenario: A turn that never calls the tool fails

- **WHEN** the rig's turn completes without invoking any facet MCP tool, or the value differs from the independent read
- **THEN** the harness is reported as a named failing target and its tier is not raised

### Requirement: Harness names are aliased to one canonical id

Runner-side execution names (for example `acp-claude-code`) SHALL be declared as aliases of one
canonical catalog id, so the deploy gate, the runner registry and the verification rig resolve the
same physical harness to the same catalog record.

#### Scenario: An execution alias resolves to its canonical id

- **WHEN** a deployment declares `acp-claude-code`
- **THEN** the gate, registry and rig all resolve it to the same catalog id and read that id's facets

### Requirement: 执行面登记与验证分面独立，install 不推定 execute

catalog 中一条 harness 的 `execute` 段（adapter / layout / names）与 `execute` 验证档位 SHALL 独立于 `install` 段与其验证档位存在与判定：`install.verified=full` SHALL NOT 推定 `execute` 已登记或已验证。`execute` 段一经声明，其字段 SHALL 成套出现（adapter 决定通道类型，layout 决定物化形状，names 是 runner 侧可点名字符串并全部登记为该 id 的 alias）；缺失成套字段的不完整 execute 段 SHALL 被不变量测试拒绝。`verified.execute` 的档位 SHALL 只能来自 rig 真跑 evidence（真实 turn 调用 facet MCP 工具并通过双读数比对），写档时必须携带 `at` 日期与 evidence 描述；无法真跑时 SHALL 如实保持空档并记录 blocker，MUST NOT 以「命令可启动」「握手成功」等代理信号代替 turn 证据。

#### Scenario: 只有 install 的 harness 不出现在托管集合

- **WHEN** 一条 harness 声明了 `install` 段与 `install.verified=full` 但 `execute` 段缺失
- **THEN** 它对 CLI 安装面可用，对 runner 托管集合不可见，部署声明该 harness 被 deploy gate 拒绝

#### Scenario: 不完整的 execute 段被不变量测试拒绝

- **WHEN** 一条 harness 的 `execute` 段声明了 adapter 但缺 layout 或缺 names
- **THEN** `lib/harness-catalog.test.js` 的不变量测试失败并点名缺失字段

#### Scenario: execute 档位必须携带真跑证据

- **WHEN** 一条 harness 的 `verified.execute` 被写为 full 而其 evidence 不含真实 turn 的双读数描述
- **THEN** 验证 pin 测试失败并指出证据不足
