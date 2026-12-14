# facet-editor-cli Specification

## Purpose
多编辑器安装面：让没有壹座账号的编辑器用户（Claude Code、Cursor 等）以最低摩擦获取功能集内容——CLI 装技能、下载面取原文，MCP 引用如实标注凭据要求（v1 不写 MCP 配置）。

## Requirements

### Requirement: Skills install into editor targets

The `@finddatatechnology/facet` CLI SHALL install a published pack's skills from the facet service into supported editor targets — CC, Cursor, ZCode, Codex, Gemini CLI, and WorkBuddy — each target using its native skill layout (user-level by default, project-level where the target supports it). Installing SHALL write each skill's content with its name and description metadata, taken from the referenced pack version's snapshot. Installing SHALL NOT require any credential and SHALL NOT depend on the target's MCP authorization behaviour. **After the skills are written, the CLI SHALL run an offline credential self-check and, per missing key, print what it is for and the one command that obtains it — it MUST NOT end an install silently when a key needed to actually run the pack is absent.**

Every skill the CLI writes SHALL be recorded in the shared applied ledger (see `harness-library-applied-ledger`) with its harness, path, content hash and the pack id/version it came from, so a later update or uninstall can retract exactly the bytes this install wrote and nothing else.

#### Scenario: Claude Code user-level install

- **WHEN** a user runs the CLI with a pack reference and the Claude Code target
- **THEN** each skill of the pack appears in the user-level skills directory with its content and metadata
- **AND** each written skill is recorded in the applied ledger with its path and content hash

#### Scenario: Install ends with an explicit credential check

- **WHEN** an install completes and the target has no usable model-call key (`sk-`) on file
- **THEN** before returning, the CLI prints that the model key is missing, what it pays for, and the one command that obtains it (`facet key provision --target <t>`)
- **AND** the two credential domains (`wgk-` tool surface vs `sk-` billing) are stated separately, never collapsed into one "missing credential"

#### Scenario: WorkBuddy install lands in its native layout

- **WHEN** a user runs the CLI with a pack reference and the WorkBuddy target
- **THEN** each skill of the pack is written as its own directory containing a `SKILL.md` under that client's native skills location, user-level by default and project-level when a project directory is named
- **AND** the CLI reports the paths it wrote

#### Scenario: Project-level install

- **WHEN** the install names a project directory
- **THEN** skills are written into that project's layout instead of the user-level directory

#### Scenario: Unsupported target is refused with guidance

- **WHEN** the CLI is asked to install to a target it does not support
- **THEN** it refuses with a message listing the supported targets, and writes nothing

#### Scenario: Unknown pack reference errors

- **WHEN** the CLI is given a pack reference that does not resolve to a published pack
- **THEN** it exits with an error naming the reference, and writes nothing

#### Scenario: A target outside the pack's declared set is refused

- **WHEN** a pack declares an install harness set and the CLI is asked for a target outside it
- **THEN** it refuses, names the declared set, and writes nothing

### Requirement: MCP references are honest about credentials

The CLI and the download face SHALL present a pack's MCP references with their real connection endpoint and an explicit notice of the credential requirement, and SHALL select the connection lane for a target from the machine-verified capability table rather than from documentation.

Three lanes exist:

- **Native OAuth** — a pre-registered static client identifier is written and the client performs authorization itself; nothing secret enters the file. Written only when the target's capability record evidences that the client consumes a static client identifier.
- **Brokered token** — the CLI completes the authorization flow and writes a short-lived access token into the target's static `Authorization` header. This lane requires no client-side OAuth support and SHALL be the default where the client honours static headers but does not consume a static client identifier.
- **Caller key** — the device-flow key established by the connect flow, retained for headless and scripted use.

Without any credential on file and without an explicit lane request, the CLI SHALL NOT write MCP connection configuration into any editor target. With a credential established, the CLI SHALL offer to write each target's native MCP configuration and SHALL say exactly which files it wrote and which lane it used.

For the WorkBuddy target the native configuration SHALL be the client's own MCP file at user level (`~/.workbuddy/mcp.json`) and at project level (`<project>/.workbuddy/mcp.json`). As of WorkBuddy 5.9.3 its user-file loader drops the `oauth` block, so the brokered-token form is the working lane for this target and the native-OAuth form SHALL NOT be presented as working there until the capability record evidences otherwise.

For a reference that declares itself a registry face (openspec: pack-face-references), the endpoint the CLI prints and writes SHALL be the face's aggregated endpoint, taken from the same resolution the publish gate and cell install use. The CLI MUST NOT derive a face endpoint by string convention from the reference name.

#### Scenario: MCP reference prints endpoint and notice

- **WHEN** an installed pack declares MCP references and no credential is on file
- **THEN** the CLI output lists each server's connection endpoint with a notice that connecting requires an authorization
- **AND** no editor MCP configuration file is created or modified

#### Scenario: Connected install writes MCP configuration

- **WHEN** a pack with MCP references is installed while a verified credential is on file and the user accepts the write
- **THEN** the target's native MCP configuration gains an entry per referenced server with the gateway endpoint and a bearer credential
- **AND** the CLI reports every file it wrote and the lane it selected

#### Scenario: WorkBuddy MCP write uses the client's own files and shape

- **WHEN** a connection is written for WorkBuddy
- **THEN** the entry is written into `~/.workbuddy/mcp.json` at user level, or `<project>/.workbuddy/mcp.json` when a project directory is named
- **AND** the entry carries `type: "http"`, the gateway `url`, and an `Authorization` header
- **AND** no other client's configuration file is touched

#### Scenario: WorkBuddy keyless write carries no credential

- **WHEN** a native-OAuth write is requested for WorkBuddy on a client build whose capability record says the user-file loader does not consume the OAuth block
- **THEN** the CLI refuses that lane for this build and names the brokered-token lane as the working alternative
- **AND** if the record later evidences that the block is consumed, the same write proceeds carrying `oauth.clientId` and `oauth.scope` with no Authorization header or other secret

#### Scenario: Keyless opt-in declined on unverified targets

- **WHEN** a native-OAuth write is requested for a target with no capability record or a stale one
- **THEN** the CLI refuses with an explanation naming the verified targets and points to the brokered-token and caller-key lanes
- **AND** no configuration file is created or modified

#### Scenario: Brokered token is short-lived and does not carry a refresh token

- **WHEN** the CLI writes a brokered token into a target's configuration
- **THEN** the written value is an access token with its expiry reported to the user, no refresh token is written, and the file's permissions are restricted so that only the owner can read it

#### Scenario: Native OAuth lane is only offered where evidenced

- **WHEN** a native-OAuth write is requested for a target
- **THEN** the write proceeds only if the target's capability record evidences that the client consumes a static client identifier; otherwise the CLI refuses with an explanation naming the brokered-token and caller-key alternatives and writes nothing

#### Scenario: Credential expiry is renewable in one step

- **WHEN** the stored credential has expired
- **THEN** a single refresh action renews it and rewrites the target's configuration, or — absent a refresh token — re-authorizes in one step, and the CLI reports which of the two happened

#### Scenario: Face reference prints and writes the aggregated endpoint

- **WHEN** a pack reference declares a registry face and the user accepts an MCP write
- **THEN** the printed endpoint and the written entry both carry the face's aggregated endpoint, and the report names the reference as an aggregated face rather than a backend server

### Requirement: Download face serves editor-neutral content

The facet service SHALL serve for any public pack version: every skill's body as raw markdown with synthesized frontmatter, and the full manifest (skills, MCP references with required groups, agent personas) — all fetchable without an account.

#### Scenario: Skill body downloads without an account

- **WHEN** an anonymous user fetches a public pack's skill route
- **THEN** the raw markdown returns with no credential required

#### Scenario: Manifest inspection without an account

- **WHEN** an anonymous user opens a public pack's detail on the facet domain
- **THEN** the full manifest is inspectable before any install

### Requirement: Install is a version snapshot

A CLI install SHALL take the referenced pack's version snapshot at install time: no subscription is created, no update push occurs, and the CLI SHALL report the installed pack id and version for traceability. The install SHALL also record the pack's manifest on its `installed.json` row so the installed pack's roles, commands and MCP references remain readable offline after install.

#### Scenario: Reinstall takes the new snapshot

- **WHEN** a user re-runs install for the same pack after a new version was published
- **THEN** the installed files reflect the new version's snapshot

#### Scenario: No subscription side-effect

- **WHEN** an editor user installs a pack via the CLI
- **THEN** no subscription record is created at the facet service

#### Scenario: Manifest readable offline after install

- **WHEN** the machine is offline and `facet packs` is run after an install
- **THEN** the installed pack's roles/commands/MCP references are listed from the recorded manifest without a network call

### Requirement: Connect walkthrough mints and verifies a caller key

The CLI SHALL provide a `connect` flow that establishes a caller key: it guides the user to the web mint surface (opening the browser), accepts the pasted key in the v1 form, and progresses to a device-authorization form (CLI polls, no paste) when the registry exposes it. The flow SHALL verify the key's liveness against the gateway before storing it locally for CLI use, refuse invalid or revoked keys with the reason, and support clearing the stored key.

#### Scenario: Pasted key is verified and remembered

- **WHEN** a user completes connect by pasting a freshly minted key and the key authenticates on the gateway
- **THEN** the CLI stores it locally, reports the owning identity's visible servers, and subsequent installs use it for MCP configuration writes

#### Scenario: Dead key is refused at connect

- **WHEN** the pasted key fails liveness (revoked, malformed, or gateway-rejected)
- **THEN** connect fails with the reason and nothing is stored

#### Scenario: Device flow replaces the paste

- **WHEN** the registry exposes device authorization and the user runs connect
- **THEN** the CLI completes the mint without any manual paste and the stored key behaves identically

### Requirement: Publish returns a self-hosted pack to the official market

The CLI SHALL provide a `publish` command that transports a pack manifest to the official facet market — from a local manifest file, or pulled from the pack's public detail on a self-hosted instance — authenticating through the device-pairing surface on the market's own domain. The CLI SHALL add no gate of its own: creator gating, manifest validation, tool-declaration gating, and author rate limiting all run on the market exactly as for a web publish, and the CLI SHALL surface their verdicts verbatim. Access tokens SHALL live only in process memory; the persisted pairing state SHALL be the device identity (id, keypair, paired account) and the source-to-official pack id mapping.

#### Scenario: Publish from a local manifest file

- **WHEN** `facet publish <path.json>` runs with a paired identity whose account is a creator
- **THEN** the manifest file is POSTed to the market's publish route and the new pack id and version are printed

#### Scenario: Cross-instance pull and push

- **WHEN** `facet publish <packRef> --from <self-hosted base>` runs and the pack is public on the source instance
- **THEN** the CLI pulls the stored manifest (including skill content) from the source instance's public detail and publishes it to the official market under the paired account's authorship

#### Scenario: Pairing on demand via bind code

- **WHEN** publish runs with no paired identity for the market domain (or the pairing was revoked)
- **THEN** the CLI prints and opens the market's bind-code page, reads a 6-digit code from stdin, pairs the device, and continues the publish

#### Scenario: Silent re-login on every run

- **WHEN** a paired device runs publish
- **THEN** the CLI silently logs in through the single-use challenge before publishing and stores no token on disk

#### Scenario: Validation errors pass through verbatim

- **WHEN** the market rejects the manifest
- **THEN** the CLI prints the market's validation errors item by item and stores nothing

#### Scenario: Creator gate refusal is surfaced with guidance

- **WHEN** the paired account is not in a creator group
- **THEN** the CLI reports the market's 403 with guidance that the paired account needs creator membership, and does not retry

#### Scenario: Source-to-official id mapping is remembered

- **WHEN** a first publish of a source pack succeeds and a later publish of the same source pack runs without `--pack-id`
- **THEN** the CLI reuses the remembered official id to append a new version; if that official pack no longer exists, the CLI reports the market's error instead of silently double-publishing

### Requirement: The CLI can browse the catalog without a known pack id

The CLI SHALL provide a discovery path that does not require the user to know a pack id in advance: `facet list` SHALL print the marketplace's listed packs (id, name, version, line/category), and `facet search <query>` SHALL print the packs matching that query by the market's own search semantics. Both SHALL accept `--base` (self-hosted marketplace), `--species` (at minimum `pack`), `--line` (a line word such as `lex` or `wire`), `--limit`, and `--json`, and SHALL read the same listing API the install path uses — no second catalog, no local cache that can disagree with the market.

Both SHALL fail honestly when the marketplace is unreachable or the query matches nothing: an unreachable market reports the base it tried and the reason, and an empty result prints an explicit "no match" rather than an empty table. Neither SHALL print anything to a pipe that a subsequent `install` cannot consume: the printed id SHALL be exactly the reference `facet install` accepts.

#### Scenario: A user lists the market without knowing ids

- **WHEN** a user runs `facet list` against a reachable marketplace
- **THEN** the output names each listed pack with an id that `facet install` accepts verbatim

#### Scenario: Search narrows by query and line

- **WHEN** a user runs `facet search 合同 --line lex`
- **THEN** only packs matching the query and belonging to the lex line are printed

#### Scenario: A self-hosted market is browsable

- **WHEN** a user runs `facet list --base https://facet.example.internal`
- **THEN** the listing is fetched from that base and the output reports it

#### Scenario: An empty result is explicit

- **WHEN** a query matches no pack
- **THEN** the CLI prints an explicit no-match message and exits without an empty table

#### Scenario: Unreachable market names the reason

- **WHEN** the marketplace does not respond
- **THEN** the CLI reports the base it tried and the failure reason, and prints no partial catalog

### Requirement: Supported modules install to catalog-declared layout

Beyond skills, the CLI SHALL install a pack's declared instructions, commands, rules and subagents into each target at the location its harness-catalog `install` facet declares, writing each as a managed block and recording it in the applied ledger. For a target whose catalog record declares no location for a given module kind, the CLI SHALL report that module as unsupported for that target and skip it with a readable reason — it MUST NOT guess a path or write to an undeclared location.

#### Scenario: Commands install where the catalog says

- **WHEN** the CLI installs a pack with one command to a target whose catalog record declares a commands directory
- **THEN** the command file is written there, and the install report names the path and records it in the ledger

#### Scenario: A module a target cannot take is reported, not guessed

- **WHEN** a pack declares a subagent and the target declares no subagents directory
- **THEN** the install report lists that subagent as unsupported for the target and the rest of the pack installs normally

### Requirement: A pack can be uninstalled from its applied records

The CLI SHALL provide an uninstall action that removes exactly the bytes recorded in the applied ledger for a pack on a target, leaving every byte outside those records untouched, and warns before removing any managed block whose content no longer matches its recorded hash. Uninstall MUST NOT remove content with no ledger record, and MUST NOT remove MCP server configurations (shared utilities other packs may reference).

#### Scenario: Uninstall removes only the pack's own bytes

- **WHEN** a user uninstalls a pack that wrote two skills and one instructions block to a target
- **THEN** those are removed, the file's other content is byte-identical to before install, and the ledger entries are cleared

#### Scenario: Hand-edited block warns before removal

- **WHEN** a managed block's current content no longer matches the ledger hash and the user uninstalls
- **THEN** the CLI warns that block was edited and requires explicit confirmation before removing it

#### Scenario: MCP config survives uninstall

- **WHEN** a user uninstalls a pack that referenced an MCP server
- **THEN** the MCP server configuration remains installed and connectable

### Requirement: 本地会话宿主

CLI SHALL 提供 `chat` 子命令，在用户本机起一个会话（REPL 或单轮 `--prompt`），底层经内核会话运行层驱动；会话状态 SHALL 落用户根，SHALL NOT 依赖任何云端服务或平台账号即可完成一轮 turn。

#### Scenario: 本地单轮对话

- **WHEN** 用户在本机执行 `facet chat --prompt "..."` 且已配置用户 provider
- **THEN** 一轮 turn 在本地完成并返回文本，状态落用户根，不触达平台

#### Scenario: 负例——必须联网登录才能对话即违约

- **WHEN** 用户已配置用户 provider 且离线，执行 `facet chat` 仍失败于"需要登录平台"
- **THEN** 判定违约

### Requirement: harness 自动发现

CLI 在执行 `chat` / `install` 且未显式指定 `--harness` / `--target` 时 SHALL 扫描已知落点判断本机已装的 harness；唯一命中则默认使用它，多个命中则要求用户选择，`--harness` / `--target` 覆盖自动发现。

#### Scenario: 唯一命中选择

- **WHEN** 本机只装了一个已知 harness 落点，执行不带 target 的 install
- **THEN** 装进该落点，无需用户指定

#### Scenario: 零命中仍可跑内建 harness

- **WHEN** 本机没有任何已知外部 harness 落点，执行 `chat`
- **THEN** 以内建 dsh harness 起会话成功；若需外部 harness 则给出明确安装指引，不是静默失败

### Requirement: 用户 provider 配置

CLI SHALL 提供 `provider` 子命令，把用户自带的 `{baseUrl, apiKey, model}` 写入用户根配置文件（0600）；解析顺序 SHALL 为 命令/env 显式 > 用户配置文件 > 平台便捷登录 > 无，SHALL NOT 默认使用平台托管凭证。

#### Scenario: 写入并生效

- **WHEN** 用户执行 `facet provider --base-url ... --api-key ... --model ...` 后 `facet chat`
- **THEN** 会话模型调用走该 base url + key，凭证文件权限 0600

#### Scenario: 负例——静默改用平台账即违约

- **WHEN** 用户已配置 provider，但 chat 实际使用了平台托管凭证
- **THEN** 判定违约

### Requirement: init 扫仓产草稿

CLI SHALL 提供 `init` 子命令：对一个目标仓（对远端 main，不信本地树）扫描真实缺口，产出一份蓝图草稿与一批 OpenSpec change 草稿；输出 SHALL 经既有校验链（`openspec validate --strict` 与 `fleet-blueprint-studio` 的蓝图校验），未过 SHALL NOT 交付。

#### Scenario: 产出一批过校验的草稿

- **WHEN** 对一个真实仓执行 `facet init`
- **THEN** 产出的 change 草稿过 `--strict`、蓝图草稿过既有蓝图校验链，未过则不交付

#### Scenario: 负例——对本地树而非远端 main 判定即违约

- **WHEN** `init` 以本地工作树（可能落后远端）为真相判定缺口
- **THEN** 判定违约

### Requirement: init 不越权落地

`init` SHALL 只产出草稿，SHALL NOT 直接批准、铸造、上架或实例化；落地 MUST 走 `fleet-blueprint-studio` 的既有六段产线（批准/铸造/上架/试跑）。

#### Scenario: 只产草稿不落地

- **WHEN** `facet init` 完成
- **THEN** 市场上不出现新包、实例化路径不出现新集群，只有草稿

#### Scenario: 负例——CLI 直接上架即违约

- **WHEN** `init` 直接把产物上架到市场或铸造
- **THEN** 判定越权
