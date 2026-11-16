## MODIFIED Requirements

### Requirement: Versioned layout preset schema

A layout preset SHALL be a versioned object declaring, per container, an ordered list of visible surface slugs (`version` plus `nav`, `settings`, `agentsTabs`), plus an optional `landing` field naming the surface the user starts on. A slug absent from a container's list is hidden by that preset. The schema SHALL carry a version field so later revisions can extend scope (chat-internal panels, interaction modes) without rewriting stored presets. The system SHALL ship two factory presets: `standard-snapshot`, the default, whose `nav` list equals the unified surface registry's nav order exactly (including platform predicates) **minus** `blueprints` — the blueprint studio's nav entry is retired into the workspace redirect, while its registry slug remains so stored presets and deep links keep resolving — whose `settings` list equals the Settings container's registry order exactly, and whose `agentsTabs` list is exactly `agents`, `tools`, `skills`, `plugins`, `mine`; and `simple`, the non-technical skeleton — navigation limited to Chat, Knowledge, Resources, Memory, Agents, Apps（the app center is the discovery and connection entry every business user must reach）; Settings limited to the Basics group (General, Account), plus 配对与绑定 (`pairing`) and Connections, where `pairing` replaces the former `devices` and `wechat-app` members of that set; and `agentsTabs` exactly `agents`, `tools`, `skills`, `plugins`, `mine`. Both presets list all five species because the material market's tabs are everyday work surfaces, not advanced configuration; a deployment that wants a narrower market narrows it through the role or user layer, and hiding `agents` is exactly the pack-marketplace narrowing, never a way around the platform predicate. `channels`, `tasks`, `fleet`, `tuning` and `machines` SHALL remain outside `simple`. Neither factory preset SHALL declare a `landing`: the factory default landing is `/chat`, so a deployment with no layout data behaves exactly as before this field existed.

The `landing` field SHALL be a string holding an in-app path, and SHALL be one of exactly two shapes: a single path segment naming a nav registry slug (`/chat`, `/fleets`, `/apps`, …), or `/boards/<line>` where `<line>` is a line the registry of board adapters serves. A value outside those two shapes SHALL fail preset validation and the whole preset SHALL be rejected — unlike a stale container slug (ignored), a malformed landing silently sends every user of that preset to the wrong first screen, so it is not degradable. A preset MAY omit `landing` (the layer does not speak to it), and a stored preset written before this field existed SHALL remain valid and byte-identical in behavior.

Presets name surfaces to KEEP; absence hides. A preset that names a slug its container no longer carries SHALL have that entry ignored rather than treated as fatal: the unknown entry SHALL NOT reject the preset, SHALL NOT blank the container, and the remaining entries SHALL still narrow and order the container. A preset naming a retired agents-tab slug (`market`, `supply`, `apps`, `build`, `creations`) SHALL have that entry canonicalized through `SURFACE_SLUG_ALIASES` to `agents` or `mine` before the known-slug check, so the stored preset stays valid and lands on its successor rather than being reported as unknown.

#### Scenario: standard-snapshot equals the registry

- **WHEN** no deployment, role, or user layer provides any layout data and `standard-snapshot` resolves
- **THEN** the rendered navigation equals the nav registry order item for item — Chat, Knowledge, Resources, Memory, 素材市场, 调优, 智能体团队, 机器, 本机运行时 (desktop only), Tasks, Apps, 渠道, 智语 — **except** that it omits the 蓝图构造间 entry (retired to the workspace redirect)
- **AND** the Settings modal shows every Settings registry slug, in registry order (General, Account, 配对与绑定, Connections, Models, Roles, Layout, 委托策略, Branding, Status)
- **AND** the Agents page renders exactly the 智能体, 工具, 技能, 插件, and 我的 sub-tabs, in that order
- **AND** the resolved landing is `/chat`

#### Scenario: standard-snapshot equals today's surfaces

- **WHEN** no deployment, role, or user layer provides any layout data and `standard-snapshot` resolves
- **THEN** the rendered navigation SHALL equal the nav registry item for item — the pre-change flat set with `tuning` and `channels` added, `fleet` relabelled 本机运行时, the `agents` entry relabelled 素材市场, and family grouping applied for presentation only — **except** that it omits the 蓝图构造间 entry
- **AND** the factory preset SHALL have been updated to the new canonical set rather than frozen to the pre-change list
- **AND** neither factory preset declares a landing, so the resolved landing is `/chat`

#### Scenario: preset without a landing keeps today's first screen

- **WHEN** a stored preset written before the `landing` field existed resolves for a user
- **THEN** the preset validates, every container resolves as before, and the user lands on `/chat`

#### Scenario: malformed landing rejects the whole preset

- **WHEN** a stored or submitted preset declares `landing` as `"https://lex.finddatatech.cloud"`, `"boards/lex"` (no leading slash), `"/boards"`, `"/boards/nonexistent-line"`, `"/nonexistent-slug"`, or a non-string
- **THEN** preset validation fails naming the offending value, and the preset is ignored as a whole rather than partially applied

#### Scenario: stored layouts referencing the apps sub-tab degrade safely

- **WHEN** a stored preset or user adjustment lists `apps` in `agentsTabs`
- **THEN** resolution SHALL canonicalize it to `agents` while the `apps` nav slug stays addressable, no Apps sub-tab renders, and a `?tab=apps` deep link lands on the 智能体 tab without error

#### Scenario: simple preset hides technical surfaces

- **WHEN** the `simple` preset resolves for a user
- **THEN** the navigation shows Chat, Knowledge, Resources, Memory, Agents, Apps only, in registry order
- **AND** the Settings modal shows only General, Account, 配对与绑定, and Connections
- **AND** the Agents page renders exactly the 智能体, 工具, 技能, 插件, and 我的 sub-tabs, in that order

#### Scenario: business-role users reach the app center

- **WHEN** a non-administrator whose primary role resolves to the `simple` preset（e.g. `stock`）opens the workbench with no deployment-layer hiding of `apps`
- **THEN** the primary navigation carries the Apps entry and it opens the app center

#### Scenario: deployment hiding of apps stays terminal

- **WHEN** the deployment hides `apps` and the user's role preset is `simple`
- **THEN** the resolved navigation omits Apps（the role layer cannot reveal a deployment-hidden surface）

#### Scenario: stored layouts referencing retired agents sub-tabs degrade safely

- **WHEN** a stored preset or user adjustment lists `apps`, `supply`, `market`, `build`, or `creations` in `agentsTabs`
- **THEN** resolution SHALL canonicalize each through `SURFACE_SLUG_ALIASES` to `agents` or `mine`, keep the preset valid, and route a `?tab=<retired slug>` deep link to the mapped tab without error

#### Scenario: stored layouts naming blueprints keep resolving

- **WHEN** a stored preset or user adjustment lists `blueprints` in `nav` after the factory preset dropped it
- **THEN** validation accepts the slug (it remains in the registry) and the item renders for that user; a fresh resolution without stored layers shows no such entry

#### Scenario: preset naming a dropped container slug is ignored, not fatal

- **WHEN** a stored preset lists `channels` in `settings` after `channels` moved to the nav container
- **THEN** that entry is ignored, the preset is not rejected, the Settings container is not blanked, and its remaining entries still narrow and order the sections

## ADDED Requirements

### Requirement: Landing surface resolution is most-specific-wins, not narrowing

Layout resolution SHALL additionally resolve a **landing**: the in-app path a user's first visit lands on. Unlike the visibility chain — where each layer may only hide or reorder what a less specific layer left, and no layer may re-reveal — the landing is a *choice*, so precedence SHALL be most-specific-wins: the user layer, then the business role's preset, then the platform's role recipe, then the deployment default, then `/chat`. The first layer that declares a landing SHALL win outright; a less specific layer's landing SHALL NOT be merged, narrowed, or combined with it.

The landing SHALL be delivered with the resolved layout as one server-computed answer (per the delivery requirement below); the client MUST NOT recompute layer precedence.

The resolved landing SHALL be forced to `/chat` whenever it names a surface the same resolution removed: a nav slug absent from the resolved `nav` list, a `/boards/<line>` whose board the deployment does not serve, or any value failing the preset's landing shape. An editing surface SHALL therefore never be able to strand a user on a page the same preset hides. This landing guard is independent of, and strictly weaker than, the terminal deployment hiding that governs visibility: hiding a surface removes it from the nav and also disqualifies it as a landing.

Administrators SHALL be exempt from the role layer for the landing exactly as they are for visibility: an administrator's landing resolves from the user layer and the deployment default only, regardless of their business role.

#### Scenario: role recipe beats the deployment default

- **WHEN** the deployment default preset declares `landing: "/apps"` and a non-administrator's business role carries a recipe landing of `/boards/lex`
- **THEN** the resolved landing is `/boards/lex`

#### Scenario: deployment default applies when no role speaks

- **WHEN** the deployment default declares `landing: "/apps"` and the user's business role has neither a preset landing nor a recipe landing
- **THEN** the resolved landing is `/apps`

#### Scenario: no landing anywhere resolves to chat

- **WHEN** no layer declares a landing and the factory presets are in force
- **THEN** the resolved landing is `/chat` and the first screen is unchanged from before this change

#### Scenario: landing on a hidden surface falls back to chat

- **WHEN** a role's preset declares `landing: "/fleets"` while the same preset's `nav` list omits `fleets`
- **THEN** the resolved landing is `/chat` and the resolved nav still omits `fleets`

#### Scenario: deployment hiding disqualifies a landing

- **WHEN** the deployment hides `apps` and the deployment default declares `landing: "/apps"`
- **THEN** the resolved landing is `/chat`

#### Scenario: a landing cannot be an unknown board

- **WHEN** a preset declares `landing: "/boards/base"` or `landing: "/boards/unknown-line"`
- **THEN** preset validation rejects the preset (the shape is `/boards/<served line>` only), and no stored preset can point at a board the platform does not serve

#### Scenario: administrators ignore role landings

- **WHEN** an administrator holds primary role `legal` whose recipe landing is `/boards/lex`, and the deployment default declares no landing
- **THEN** the resolved landing is `/chat`

#### Scenario: resolution is delivered server-computed

- **WHEN** an authenticated user reads the boot config endpoint
- **THEN** the response carries both the resolved layout and the resolved landing, and the client navigates from that answer without recomputing layer precedence

### Requirement: Three-layer resolution reaches hosted cells intact

Where a hosted deployment resolves layout in a gateway process and stamps the result onto each cell request, the stamped payload SHALL carry the landing alongside the default preset, the per-role preset map, and the terminal hidden list. The gateway's suppression of an otherwise-empty payload SHALL treat "any landing configured" as non-empty: a deployment that configures only a landing SHALL still stamp the payload. A cell that receives a payload without landing keys SHALL resolve as if no landing were configured (falling through to its own deployment default and then `/chat`), so an older cell stays correct against a newer gateway and vice versa.

#### Scenario: landing-only configuration still reaches the cell

- **WHEN** the gateway store has a per-role landing configured and the default preset is still the factory default, with no hidden surfaces
- **THEN** the gateway stamps the layout payload (it is not suppressed as empty), and the cell resolves that role's landing

#### Scenario: an older cell ignores landing keys

- **WHEN** a cell predating this field receives a stamped payload carrying landing keys
- **THEN** the cell resolves its layout as before and lands on `/chat`, with no error

#### Scenario: a newer cell against an older gateway

- **WHEN** a cell receives a stamped payload with no landing keys
- **THEN** it resolves the deployment default landing from its own store and falls back to `/chat` when that is unset
