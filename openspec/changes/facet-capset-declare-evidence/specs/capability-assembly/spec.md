# capability-assembly Specification

## ADDED Requirements

### Requirement: pack manifest 能力声明经发布/安装共用校验并产出 declared 原子

`validatePackManifest`（发布/安装共用）SHALL 校验 `manifest.capabilities[]`：id/kind/ref/summary 必填，requires 仅引用同包声明，kind=skill/mcp 的 ref 必须在 manifest 的 skills/mcpServers 中存在；违规 MUST 被拒绝并以 `{error, entry, code}` 点名条目、键或引用。合法声明经 capability catalog MUST 产出 `origin: "declared"` 原子，requires 归一化为 `<packId>:<localId>`。

#### Scenario: 合法声明通过校验并产出 declared 原子，非法声明被点名拒绝

- **GIVEN** 一个 pack manifest 的 `capabilities[]` 声明合法能力（`id`/`kind`/`ref`/`summary` 齐全，`requires` 指向本包内能力，skill/mcp `ref` 在 manifest 声明中存在）
- **WHEN** 走 `validatePackManifest` 与 capability catalog
- **THEN** 声明通过校验并产出 `origin=declared` 原子；未知键（如 `capabilities[i].oops`）、不存在的 `requires`（如 `capabilities[i].requires` 含 `'ghost'`）、未在 manifest 声明的 skill/mcp `ref`（`capabilities[i].ref`）被拒绝并由校验器点名

### Requirement: 无 capabilities[] 的存量 pack 自动派生 derived 原子

没有 `capabilities[]` 的存量 pack manifest 经 capability catalog MUST 把未声明的每个 `skills[]` 与 `mcpServers[]` 派生为 `origin: "derived"` 原子且不跳过（`skipped=0`）；skill 未声明成本时按 `SKILL.md` 字节/3 向上取整并夹在 `120..20000`（`costSource: "estimated-bytes"`），缺正文时 cost 保持 null。

#### Scenario: 存量 pack 的每个 skill 与 MCP 都派生为 derived 原子

- **GIVEN** 一个存量 pack manifest 没有任何 `capabilities[]`
- **WHEN** 构建能力目录
- **THEN** 它的每个 `skills[]` 与 `mcpServers[]` 自动派生为 `origin=derived` 原子，skill 成本按 `SKILL.md` 字节/3 估算并夹在 `120..20000`（30B→120、90000B→20000、900B→300；无 SKILL.md 为 null），不被跳过

### Requirement: capability catalog 输出与 pack manifest 对账

`facet capability catalog --json` MUST 返回与 packs 目录一致的 `packs`、`count`、`declared`、`derived`、`skipped` 与 `atoms[]`：`count=declared+derived=atoms.length`、`skipped=[]`，每条 declared 原子的 `ref` 可在对应 manifest 找到。v0 基线快照（`4b0da68060`，`tide-guide` v1.14.0 12 条声明）MUST 得 16/35/12/23/0；仓库后续演进仍须保持对账等式。

#### Scenario: 仓库 packs 目录的 catalog 计数对账且 declared ref 可在 manifest 找到

- **GIVEN** 仓库 packs 目录（含 `tide-guide` 的能力声明）；v0 基线快照为 `tide-guide` v1.14.0 的 12 条声明
- **WHEN** 执行 `facet capability catalog --json`
- **THEN** v0 基线快照返回 `packs=16 / atoms=35 / declared=12 / derived=23 / skipped=0`，当前仓库 `packs/` 返回与各 manifest 独立统计一致的 `packs/atoms/declared/derived/skipped=0`（基线 5c215bb 为 23/60/17/43/0），且每条 declared 原子 `ref` 都能在 manifest 找到