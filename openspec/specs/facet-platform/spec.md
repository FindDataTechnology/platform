# facet-platform Specification

## Purpose
FACET（facet）独立服务的平台契约：功能集市场与注册处以独立部署的形态对外（ADR-0015），壹座深度嵌入但互不隶属，身份经同一 IdP 双通道到达，服务面经内部只读 API 取部署数据。

## Requirements

### Requirement: The facet service deploys independently

The facet service SHALL be a standalone deployable — own process, own data store, own public domain — whose availability does not depend on any 壹座 process: with 壹座 entirely down, the facet surface serves browsing, detail, skill downloads of public packs, direct OIDC login, **and the fleet organization plane (fleet list, organization detail, roster/cadence/KPI-slot reads, decisions)**. 壹座 SHALL mount its marketplace surface as a same-origin reverse proxy onto the facet service: requests arriving through the proxy carry a server-verified forwarded identity, which the facet service SHALL accept as authoritative only when the request also carries the configured internal proxy credential. Both 壹座 deployment topologies (single-process and multi-cell gateway) SHALL implement the proxy; the production single-process topology is the acceptance-tested one.

The fleet organization plane is **not** an execution plane: its independence requirement covers organization data only. Whether a fleet actually runs, and on which harness, is decided and reported by an external executor; the facet MUST NOT require one to be online in order to serve its organization surfaces, and MUST NOT claim a fleet is running when no executor is attached.

#### Scenario: Marketplace survives 壹座 being down

- **WHEN** every 壹座 process is stopped and a visitor opens the facet domain
- **THEN** browsing, detail, and skill download of public packs work, and direct OIDC login works

#### Scenario: Fleet organization survives 壹座 being down

- **WHEN** every 壹座 process is stopped and a signed-in user opens the facet's fleet list and one fleet's organization detail
- **THEN** both render from the facet's own store, with no upstream-unreachable state

#### Scenario: 壹座 embedded marketplace is same-origin and unchanged

- **WHEN** a logged-in 壹座 user opens the marketplace surface through the proxy
- **THEN** the surface behaves as before with no cross-domain redirect or re-login, and the facet service resolves the user from the forwarded verified identity

#### Scenario: Forged forwarded identity is refused

- **WHEN** a request reaches the facet service on its public domain carrying a forwarded-identity header without the internal proxy credential
- **THEN** the header is ignored and the request is treated as anonymous

### Requirement: The serving plane reads deployments from the facet service

The facet service SHALL expose an internal read-only deployments API for the serving plane (万星 facade): listing all deployments, resolving a pack's author identity, and listing a pack's deployment rows. The API SHALL be authenticated by an internal shared credential and SHALL NOT be reachable through the public surface without it. The facade SHALL resolve deployed agents through this API rather than any process-local access to the marketplace store.

#### Scenario: Facade resolves an agent after the marketplace moved out

- **WHEN** the facade resolves an agent slug, lists deployments, or checks a pack's author
- **THEN** it does so via the facet service's internal deployments API and behaves exactly as before the marketplace moved out

#### Scenario: Internal API refuses public access

- **WHEN** the deployments API is called without the internal credential
- **THEN** the call is refused and no deployment data is returned

### Requirement: MCP catalog cards on the facet surface

The facet surface SHALL present the supply spine's MCP servers as cards — name, description, connection endpoint reference, required group when present, the declared tool count, and the "when to use" guidance when the entry carries it — read directly from the unified spine store (openspec: supply-store) instead of aggregated from the registry, honoring the same visibility gating the spine enforces for the viewing identity. When a spine entry carries a supply annotation (per `supply-annotation-overlay`), the card SHALL render the annotation's human track for the resolved locale (request `locale` parameter > `Accept-Language` > zh; missing locale falls back to zh, unannotated entries fall back to the stored raw text); the raw stored name and description SHALL remain visible in the depth view. Each card SHALL open a per-server depth view carrying: the server's tool surface (each tool's name and description, as stored on the spine entry; when a tool carries an annotation, its localized human label and summary SHALL render alongside the raw name and the raw name SHALL NOT be replaced; a server whose tool snapshot is absent renders an explicit "not captured" note rather than an empty list), its provenance (license and provider organization when the entry carries them; an entry without them SHALL render an explicit "not declared" mark, never an invented value), its required group and hosting tier as declared, and its endpoint with the connection essentials. The catalog and depth data SHALL be fetched with an explicit `locale` parameter derived from the surface's own locale selection, and a locale change SHALL refetch the data — the annotation language SHALL follow the user's chosen locale, not merely the browser's `Accept-Language`. The depth data SHALL load on demand — the card list payload SHALL NOT carry the tool surface. On large tool surfaces the depth view SHALL present tools in a space-efficient multi-column layout with per-tool descriptions constrained to a readable preview that expands on demand, and SHALL offer client-side filtering and grouping by tool-name prefix (a zero-data signal) — scanability governs density; when the surface renders more than one group, the depth view SHALL additionally carry an in-page jump navigation naming every group with its member count and moving the reader to that group; localized annotation labels lead where present and the raw name SHALL remain visible. The facet surface is the host of the registration truth for this species: entry writes pass only through the spine write gate with identity and audit, and the registry's software, domain, and deployment location remain unchanged (ADR-0015).

The facet surface SHALL additionally present a skills catalog: the spine store's skills as a browsable listing — name, description, upstream source repository when declared, author when declared, tags — under the same visibility gating (public entries visible anonymously; group-gated entries visible to a viewer whose identity carries a matching group). When a skill carries a supply annotation, its human track SHALL render for the resolved locale with the same fallback chain; unannotated skills render their stored raw text. The skills listing SHALL carry the provenance marks openspec: ecosystem-curation promises (upstream repository and license visible; ecosystem vs FindData-official distinguishable), and SHALL be read-only like the MCP surface: skill writes pass only through the spine write gate.

#### Scenario: Visible MCP servers appear as cards

- **WHEN** a visitor opens the facet surface's MCP section
- **THEN** spine store MCP servers visible to that identity are listed as cards with their endpoint reference

#### Scenario: Cards are read-only

- **WHEN** the facet surface is used by any identity
- **THEN** no spine entry is created, modified, or deleted except through the spine write gate, which carries the acting identity and audit

#### Scenario: The depth view carries the tool surface and provenance

- **WHEN** a visitor opens a server's depth view
- **THEN** every captured tool renders with its name and description, and the license, provider organization, required group, and endpoint render as declared on the spine entry

#### Scenario: Annotated entries render the resolved locale

- **WHEN** a visitor requests the catalog with `locale=en` for a server whose annotation carries zh and en tracks
- **THEN** the card renders the en human name and summary
- **WHEN** the same entry is requested with `locale=ja`
- **THEN** the card renders the zh track (no third-language fallback)

#### Scenario: Unannotated entries render byte-identical

- **WHEN** a visitor opens the catalog with any locale for an entry without annotations
- **THEN** the rendered name and description equal the stored raw text, exactly as before the annotation layer existed

#### Scenario: Missing metadata renders honestly

- **WHEN** a server's spine entry has no license, no provider organization, or no captured tool snapshot
- **THEN** the depth view renders an explicit not-declared / not-captured mark for that field, never an empty area and never an invented value

#### Scenario: The tool surface is loaded on demand

- **WHEN** a visitor opens the MCP section without opening any depth view
- **THEN** the card list renders without the tool surfaces; opening a depth view loads that server's tools

#### Scenario: Locale switch refetches data in the chosen locale

- **WHEN** a visitor whose browser prefers Chinese switches the surface locale to English
- **THEN** the catalog and depth data are refetched with `locale=en` and annotated entries render their English human track — chrome and data flip together

#### Scenario: Large tool surfaces group and filter

- **WHEN** a depth view carries a tool surface of over fifty tools
- **THEN** tools render in a multi-column layout grouped by name prefix with a client-side filter, and the filter narrows the list as the visitor types

#### Scenario: Long descriptions fold and expand

- **WHEN** a tool's description (annotated summary or raw text) exceeds the preview constraint
- **THEN** it renders clamped with an expand affordance; expanding reveals the full text and the raw name stays visible throughout

#### Scenario: Cards distinguish scale and state the entry point

- **WHEN** two servers with very different tool counts are listed — one with a single tool, one with a hundred or more
- **THEN** each card states its own declared tool count and its own "when to use" guidance, so the two cards are distinguishable without opening either
- **WHEN** a server carries no declared tool count or no "when to use" guidance
- **THEN** that card omits the item rather than rendering a zero or an invented sentence

#### Scenario: A large tool surface carries a jump navigation

- **WHEN** a depth view renders more than one tool group
- **THEN** a jump navigation lists every group with its member count, and selecting one moves the reader to that group's block without leaving the view

#### Scenario: Skills render with provenance

- **WHEN** a visitor opens the skills catalog
- **THEN** each visible skill renders with its description, upstream repository and author when declared, and tags; ecosystem entries are distinguishable from FindData-official entries by their provenance mark

#### Scenario: Skills gating follows the viewer's identity

- **WHEN** an anonymous visitor and a viewer with a required group each open the skills catalog
- **THEN** public skills appear for both, and group-gated skills appear only for the viewer whose identity carries a matching group

#### Scenario: The skills surface is read-only

- **WHEN** the facet surface's skills catalog is used by any identity
- **THEN** no spine skill entry is created, modified, or deleted except through the spine write gate

### Requirement: Marketplace data migrates without identity breaks

Published packs, versions, and subscription records SHALL migrate from the 壹座-hosted marketplace store to the facet service's store with pack ids, version numbers, and identity keys unchanged. Installed snapshots in subscribers' cells SHALL keep working throughout the cutover, and skill-body URLs minted before cutover SHALL remain resolvable during a transition window (redirect or dual-serve).

#### Scenario: Installed packs survive cutover

- **WHEN** the marketplace moves to the facet service
- **THEN** subscribers' cells keep their installed packs working, and update badges appear as before once the embedded surface is repointed

#### Scenario: Old skill URLs keep resolving

- **WHEN** a skill-body URL minted before cutover is fetched during the transition window
- **THEN** it resolves (redirect or dual-serve) to the same content

### Requirement: The facet web shell carries a product intro view

The facet web shell SHALL serve an entry view at the hash root `#/` as the default landing. The view
SHALL state what the product **enables** and what it **offers**, in this order: (a) the material
narrative — what a material is, and the five species each as one card with a concrete example;
(b) the **live material inventory gallery** (species tabs, official/facade badges, category
filtering, search, per-species counts and the as-of date); (c) a **team-templates** section stating
that a pack may be a fleet template whose roles declare a cadence, KPI slots, orchestration edges and
acceptance assertions, so installing one into a platform yields a team of posts that fire on schedule
— this section SHALL NOT be omitted on the grounds that not every pack is a team; (d) a
**creation-path** section presenting the studio as the route from a described team to a running one,
naming its four stages (AI draft → human adopt → cast/publish → instantiate a team), and stating that
the model drafts while the human's adoption is the single gate — the studio entry SHALL be reachable
from this section; (e) three cards — what a pack contains (skill sources, MCP references, agent
personas; a team pack may also declare the memory axes, console blocks, and roster, each rendered as
its own section when declared and stated explicitly as undeclared when not — plus version, tags, and
author; the detail view exposes every skill's full body and the version history), subscribe and
install are two different acts, and version snapshots; (f) a text path figure — creator --publish-->
the market --subscribe--> 壹座 (one-click install into the conversation runtime, MCP credentials
already wired) and the market --CLI install--> the supported editors' skill directories (skill
snapshot on disk, MCP references printed); (g) a quick start carrying the published CLI form
`npx @finddatatechnology/facet install <pack id or URL containing the id>` with `--target` naming the
supported editors; and (h) a backlink to the official site's facet line page.

The narrative sections — everything except the gallery — SHALL be static: no market or catalog live
data, no loading or empty states, identical rendering when the catalog API is unreachable. The
**gallery is the view's one dynamic region**: it SHALL refresh from the catalog on load, fall back to
the generated snapshot when that fails, label which one it is showing with an as-of date, and never
render an empty inventory while a valid snapshot exists. A reader SHALL be able to read the whole
narrative and navigate the shell with the catalog API entirely down.

The line-page backlink SHALL follow the active locale (`/zh/products/facet` under zh,
`/products/facet` otherwise). Editorial facts in the narrative SHALL be limited to what is verifiable
at build time — **no static counts in prose** (no pack totals, no percentages, no "N editors" claims).
Counts appear only in the gallery, where they are data read at render time and carry their as-of
date. Naming which editors the CLI supports IS permitted and is not a count: it is the CLI's
contract, and the CLI is its source. The install command SHALL stay single-sourced (the packs
footnote carries only the `facet help` pointer, no duplicated install line). Copy SHALL come from i18n
keys authored in all five locales (en is the source of truth; `scripts/check-locales.js` enforces
key-set parity, so "fallback" is a safety net, not the authoring mode). The studio entry renders as a
link whose visibility follows the confirmed login state, never a data fetch.

The intro view's description of what a pack contains SHALL agree with the pack detail view's section
set: any content class the detail view renders as its own section (memory, console, roster) SHALL be
named on the intro as an optional declaration of a team pack, and MUST NOT be presented as content
every pack carries.

#### Scenario: first visit lands on the intro

- **WHEN** a visitor opens the facet domain without a hash
- **THEN** the entry view renders as the landing with the material narrative, the gallery, CTAs into the packs market and the MCP catalog, and (when signed in) the studio entry, and no credential is required to read it

#### Scenario: the narrative is static, the gallery is not

- **WHEN** the packs market API or the MCP catalog API is unreachable or slow
- **THEN** the narrative sections render identically with no loading state, and only the gallery degrades to its snapshot labeled with an as-of date

#### Scenario: intro stays static

- **WHEN** the packs market API or the MCP catalog API is unreachable or slow
- **THEN** every narrative section renders identically with no loading state, and only the gallery degrades to its snapshot with an as-of date

#### Scenario: the gallery never renders empty

- **WHEN** the live refresh fails and a valid snapshot exists
- **THEN** the gallery renders the snapshot's materials with its as-of date, never an empty inventory

#### Scenario: intro states what the product enables

- **WHEN** the intro view renders
- **THEN** its body names what a pack contains, that a team pack can yield a scheduled team of posts, and how the studio turns a described team into a running one — not only how a pack is packaged

#### Scenario: intro describes the product's own mechanics

- **WHEN** the intro view renders
- **THEN** its body names what a pack contains, distinguishes subscribing from installing, explains version snapshots, and draws the install paths as a text figure — rather than touring the five product lines

#### Scenario: team templates are presented as a first-class use

- **WHEN** the intro view renders
- **THEN** the team-template section is present and explains cadence, KPI slots, orchestration edges and acceptance assertions, regardless of what share of the catalogue is a team today

#### Scenario: creation path names the human gate

- **WHEN** the intro's creation-path section renders
- **THEN** it names the four stages and states that the human's adoption, not the model's output, is what enters the pack

#### Scenario: no counts are claimed

- **WHEN** the intro's narrative copy is reviewed against the catalogue
- **THEN** no prose carries a pack total, percentage, or other figure a newer catalogue would falsify; figures appear only in the gallery, labeled with their as-of date

#### Scenario: CLI fact stays verifiable and single-sourced

- **WHEN** the intro view and the packs footnote both mention the CLI
- **THEN** the intro view carries the published package name and install form, and the footnote carries only the `facet help` pointer

#### Scenario: line-page backlink follows locale

- **WHEN** the active locale is zh-CN and the visitor follows the intro view's official-site link
- **THEN** it targets `/zh/products/facet`; under en (or fallback locales) it targets `/products/facet`

#### Scenario: intro and detail view agree on the section set

- **WHEN** a visitor reads the intro's description of what a pack contains and then opens any pack's detail view
- **THEN** every content class the intro names as optional corresponds to a section the detail view can render, and the intro names no content class that the detail view never renders

### Requirement: The facet shell carries a docs view

The facet web shell SHALL serve a documentation view at `#/docs`, publicly reachable without a credential, whose first screen routes the visitor by intent instead of by product jargon: four reader entries (install an agent, publish an agent, connect an MCP service, navigate this site), each leading to the section that answers it. Behind those entries the view SHALL carry: (a) an install section leading with 壹座 (the first-citizen path: subscribe in the market, then install into the runtime via 壹座's own surface with MCP credentials already wired — no command line), followed by one page per install-capable harness in the harness catalog — each carrying the install command at one-command level, that harness's skills directory, its native MCP configuration file, and the deep guide for it; (b) an MCP access section presenting both connection paths honestly — the universal caller-key path (mint a `wgk-` key in the registry console, verify and store it with the CLI's connect flow, then let install write each target's native MCP configuration) and the client-native OAuth discovery path (the registry refuses unauthenticated MCP requests with a `WWW-Authenticate` header pointing at the protected-resource metadata, and serves the RFC 9728 / RFC 8414 discovery documents) — stating that zero-paste completion depends on the client's own support, since dynamic client registration is not offered; the section SHALL also carry the free-quota / paid-tier / revocation essentials; (c) a creation quickstart: the creator-group prerequisite, the three authoring routes (in-editor draft, one-click conversion from a custom preset, and manifest publish from the creator console), the version discipline (published versions immutable; an optional per-version note), the subscribe-vs-install distinction, and the deep authoring guide; and (d) a site-navigation section stating, in the viewer's language, what each shell entry is for and which path to take for which goal.

Deep guides SHALL be reachable from this host without leaving the viewer's network path: the guide destination SHALL be served from a location reachable on the mainland network, and a public-repository copy MAY be offered as a secondary link, never as the only path. The view SHALL carry a persistent table of contents that reflects the section the reader is currently in, and a client-side search over the view's own copy. In-page navigation SHALL NOT introduce new hash routes.

The view SHALL be fully static — no market or catalog live data, no loading or empty states — and its copy SHALL come from i18n keys authored in all five locales (en source of truth; `scripts/check-locales.js` enforces parity). Command strings, package name, target directories, and native MCP configuration file paths SHALL be single-sourced from the harness catalog, never re-typed into copy; a unit test SHALL assert the documentation facts table equals the catalog so the docs cannot drift from it. Facts SHALL be limited to what is verifiable — no counts of servers, tools, or skills (those live on the live `#/mcp` surface).

#### Scenario: docs render statically and anonymously

- **WHEN** an anonymous visitor opens `#/docs` directly
- **THEN** the reader entries and all sections render with no credential and no dependency on any live API

#### Scenario: the first screen routes by intent

- **WHEN** the docs view renders
- **THEN** four reader entries are visible before any section body, and activating one moves the reader to the section that answers it

#### Scenario: 壹座 leads the install section

- **WHEN** the install section renders
- **THEN** 壹座 is the first and default-selected path, and every install-capable harness in the catalog follows as a switchable page

#### Scenario: each target page carries verifiable essentials

- **WHEN** a visitor switches to an editor target's page
- **THEN** the install command, that target's skills directory, and its native MCP configuration file render, all taken from the catalog record

#### Scenario: both MCP paths are stated honestly

- **WHEN** the MCP access section renders
- **THEN** the caller-key path and the OAuth discovery path are both presented, and the OAuth path states that zero-paste completion depends on the client's support rather than promising it universally

#### Scenario: deep guides are reachable from this host

- **WHEN** a reader follows a target's deep guide or the authoring guide
- **THEN** the destination resolves without requiring a host outside the mainland network path, and no guide is reachable only through a public-repository URL

#### Scenario: the table of contents follows the reader

- **WHEN** the reader scrolls into the MCP access section
- **THEN** the table of contents marks that section as current

#### Scenario: docs facts cannot drift from the CLI

- **WHEN** the documentation facts table and the harness catalog are compared
- **THEN** the target set, every skills directory, and every native MCP configuration path are equal

#### Scenario: docs carry no drifting counts

- **WHEN** the docs view renders
- **THEN** it names no server, tool, or skill counts, directing the visitor to the live `#/mcp` surface instead

### Requirement: Shell views are addressable hash routes

The facet web shell SHALL address every view through a stable hash route, and **every one of them
SHALL be reachable**. The root path `/` SHALL be owned by the shell's single-page application: no
static page, no separate site, and no other handler SHALL answer `/` in a way that shadows the shell.

The routes SHALL be: `#/` the entry view, `#/packs` the storefront, `#/mcp` the MCP catalogue,
`#/docs` the documentation view, `#/mine` the creator console, `#/curate` the curation board,
`#/studio` the creation studio, and `#/fleets` the fleet view. Reading routes SHALL be reachable
anonymously; authoring and curation routes SHALL require the identity their own requirements state,
and a denied route SHALL render the entry view rather than a blank shell.

A route SHALL NOT be reachable only by memory: the shell's navigation SHALL expose every view the
signed-in visitor is entitled to, so a restored deployment cannot leave a view addressable but
unfindable.

#### Scenario: the root belongs to the shell

- **WHEN** any client requests the bare root path of the canonical domain
- **THEN** the shell's document is served and the entry view renders — never a separate static page

#### Scenario: every view is reachable

- **WHEN** a signed-in visitor navigates the shell
- **THEN** the storefront, MCP catalogue, docs, creator console, curation board, studio, and fleet view are each reachable both by navigation and by their hash address

#### Scenario: a denied view does not blank the shell

- **WHEN** an anonymous visitor opens a route that requires identity
- **THEN** the entry view renders instead of an empty shell, and the route remains reflectable in the address

#### Scenario: deep link and refresh

- **WHEN** a visitor opens `#/mcp` directly, or reloads while on `#/packs`
- **THEN** the matching view renders with its entry active

#### Scenario: tab and hash stay in sync

- **WHEN** a visitor switches to the packs market tab
- **THEN** the location hash becomes `#/packs` and a reload keeps that view

#### Scenario: unknown hash falls back

- **WHEN** the location hash is unknown or empty
- **THEN** the entry view renders as the landing

#### Scenario: borrowed view needs no routing context

- **WHEN** the packs market view mounts on the facet shell and public packs exist
- **THEN** pack cards render and the view is interactive (search, detail dialog)
- **AND** the shell's own views mount with no routing provider and no host-only navigation affordance renders in them

#### Scenario: conditional tabs follow identity

- **WHEN** an anonymous visitor, a signed-in creator, and an admin each load the shell
- **THEN** the anonymous visitor sees only the public entries; the creator sees the same ones plus the creation face, and reaches the creator console (`#/mine`) from the account control; the admin additionally reaches the curation board (`#/curate`) from the account control
- **AND** typing `#/mine` or `#/curate` directly still resolves for a viewer whose identity grants it

#### Scenario: the creation face navigates honestly

- **WHEN** a viewer inside `#/studio` activates the face's back control or a run-domain affordance
- **THEN** the back control returns to the packs market within the shell, and every cross-domain affordance opens 壹座 as a real external link
- **AND** no control inside the face is a no-op because its destination is absent on this host

#### Scenario: depth views stay inside the mcp hash

- **WHEN** a visitor opens a server's depth view or the skills catalog
- **THEN** the view renders within `#/mcp` (no new top-level hash is introduced), and a reload on `#/mcp` returns to the catalog

#### Scenario: machine paths are not masked by the shell

- **WHEN** an agent requests `/llms.txt`, `/llms-full.txt`, `/catalog.json` or `/robots.txt` on the facet host
- **THEN** the owner of those surfaces answers with their own bytes (or an explicit error status when it cannot) — never the shell HTML, and never a soft 200

#### Scenario: human deep entry still resolves after the machine-path rule

- **WHEN** a visitor loads `#/docs` or `#/packs` directly in a browser
- **THEN** the shell document is served as before and the view renders

### Requirement: A view failure cannot blank the shell

The facet web shell SHALL contain view failures: when any view throws during render, the shell (site mark, tabs, header controls, footer) SHALL remain rendered and the main area SHALL show an inline error notice in place of the failed view. A failed view SHALL NOT unmount the shell or blank the page, and switching to another tab after a failure SHALL render that view normally.

#### Scenario: a view crash is contained

- **WHEN** the active view throws during render
- **THEN** the header, tabs, and footer stay visible and the main area shows an inline error notice

#### Scenario: tabs still work after a contained failure

- **WHEN** a view has failed and the visitor switches to another tab
- **THEN** the other view renders normally

### Requirement: The facet surface carries a creator console

The facet web shell SHALL provide a creator console at `#/mine` for signed-in users in the creator group, reachable from the account control and from the creation face: it lists the packs the viewer authored (with version history), offers unpublish (the unlisted semantics of openspec: pack-marketplace), toggles pack visibility between public and private (openspec: pack-visibility), and offers a publish-from-manifest entry that submits a manifest to the same identity-gated publish endpoint the cell-assembled flow uses, surfacing validation errors verbatim. The console SHALL be the single author-management surface — a drafts-and-published model SHALL NOT be split across two primary navigation entries. The creator console's version history SHALL render through the same version-list presentation the public detail view uses (openspec: pack-marketplace, Browse, search, and inspect): one shared component serves both surfaces, its rows carrying version number, publish time, publisher, the version's note when present, and per-version manifest/skill links — the author surface and the public surface cannot drift. Cell-side surfaces — installed-packs management and cell-assembled drafts — SHALL remain 壹座-only; the facet install surface keeps its guided refusal.

#### Scenario: the author sees their packs

- **WHEN** a signed-in creator opens `#/mine`
- **THEN** the packs they authored are listed with latest version and visibility state, and no pack authored by someone else appears

#### Scenario: publish from manifest on the facet surface

- **WHEN** the creator submits a manifest through the creator console and the manifest is valid
- **THEN** a new pack (or a new version of the named pack) is published under their identity
- **AND** the console surfaces the returned identifier and version

#### Scenario: publish from manifest surfaces validation errors

- **WHEN** the creator submits a manifest that fails validation
- **THEN** the console shows the validation errors verbatim and nothing is stored

#### Scenario: install stays a base surface

- **WHEN** any visitor reaches the facet creator console
- **THEN** it offers no cell install action, consistent with the install surface's guided refusal

#### Scenario: version history shares the public presentation

- **WHEN** a creator expands a pack's version history on `#/mine`
- **THEN** the rows render through the same version-list presentation the public detail view uses, showing note-when-present and the same per-version manifest/skill links
- **AND** an update to the shared presentation changes both surfaces together

### Requirement: Curation is a facet-admin surface

The facet web shell SHALL provide a curation board at `#/curate` for admins, reachable from the account control: it lists all packs (including unlisted and private) and lets the admin edit a pack's curation state — category, domain tags, featured flag — and read back the current state. The board SHALL NOT be limited to a fixed slice of the catalogue: every pack SHALL be reachable through paging or search, and the board SHALL name how many packs exist in total. Category SHALL be chosen from the declared vocabulary, not typed as a free-form identifier; the domain axis SHALL use the same vocabulary. A row's edits SHALL be committed in one action and one request, and an uncommitted change SHALL be visibly distinguishable from a committed one. Non-admins SHALL NOT reach the board; the curation write endpoint SHALL reject them. Curation SHALL be presentation-level only: it never changes pack visibility, content, or installability.

#### Scenario: admin curates from the board

- **WHEN** an admin sets a category and features a pack on the curation board
- **THEN** the market listing shows that pack under the category filter and in the featured rail, and the pack's detail carries the category

#### Scenario: the whole catalogue is reachable

- **WHEN** the market holds more packs than one page of the board
- **THEN** the admin reaches every pack through paging or search, and the board states the total count

#### Scenario: one row commits one change

- **WHEN** an admin changes a pack's category, its domain tags, and its featured flag before committing
- **THEN** the three edits are sent in one request and the board reads back the committed state

#### Scenario: category comes from the vocabulary

- **WHEN** an admin edits a pack's category
- **THEN** the available values come from the declared vocabulary, and no free-text identifier input is offered

#### Scenario: non-admin cannot curate

- **WHEN** a non-admin calls the curation endpoint directly
- **THEN** the request is rejected and no curation state changes

### Requirement: Pack usage is readable on the facet surface

The facet service SHALL expose per-pack usage aggregates (weekly active users and rounds) on its curation board by proxying the platform gateway's usage aggregate over an in-cluster service credential. When the aggregate source is unconfigured or unreachable, the board SHALL show an honest degraded notice and everything else on the board SHALL keep working; the facet surface SHALL never write usage data.

#### Scenario: usage appears on the curation board

- **WHEN** an admin opens the curation board and the usage aggregate is reachable
- **THEN** each pack shows its weekly-active and round counts

#### Scenario: usage degrades honestly

- **WHEN** the usage aggregate is unreachable
- **THEN** the curation board shows a degraded notice in place of usage numbers and curation controls keep working

### Requirement: Site marks are text characters sized by placement

Every site mark in the shell SHALL be a text character block (a styled square rendered from text, no image asset): the header navigation SHALL use the line's single character (谦), and the footer brand block and the ladder rows SHALL use the line's two-character mark (FACET, 壹座, 识律, 柏讯, 万星). The Chinese characters SHALL be preserved in every locale, and the shell SHALL add no SVG or raster mark asset.

#### Scenario: header uses the single character

- **WHEN** a visitor views the header on any view
- **THEN** the site mark renders as the single character 谦 beside the site name

#### Scenario: footer and ladder use two-character marks

- **WHEN** the footer brand block and the ladder rows render
- **THEN** each mark renders as the line's two-character mark (FACET in the brand block; 壹座/识律/柏讯/FACET/万星 in the ladder)

#### Scenario: marks carry no image asset

- **WHEN** the shell renders in any locale
- **THEN** the marks are text, with no image request and no mark asset added to the bundle

### Requirement: The shell footer carries the five-line ladder

The intro landing's footer SHALL render a "寻数产品线" ladder: one row per line carrying the line's two-character mark (壹座, 识律, 柏讯, FACET, 万星), the ladder number written as the Chinese numeral (一, 十, 百, 千, 万 — per the naming contract 壹=1, 识=10, 柏=100, 谦=1000, 萬=10000), and the contract Chinese line name, with the facet row marked 当前站点. Each row SHALL link to that line's official page, following the active locale (`/zh/products/<line>/` under zh, `/products/<line>/` otherwise). Under non-Chinese locales the line-name column SHALL use the English concept names (Base, Lex, Wire, Facet, Constellation) while the two-character marks keep their Chinese characters. The figure SHALL be plain text with no image assets. The ladder is an intro-landing element: the tool views (`#/packs`, `#/mcp`, `#/docs`, `#/mine`, `#/curate`) carry the filing-only footer (see: brand, contact, mission, and filing statements) and SHALL NOT render the ladder.

#### Scenario: ladder on every view

- **WHEN** a visitor opens any view other than the intro landing `#/`
- **THEN** the footer renders no ladder figure
- **AND** on the intro landing the footer renders the five rows 一 壹座, 十 识律, 百 柏讯, 千 FACET (marked 当前站点), 万 万星

#### Scenario: tool views carry no ladder

- **WHEN** a visitor opens `#/packs`, `#/mcp`, `#/docs`, `#/mine`, or `#/curate`
- **THEN** the footer shows only the filing line and no ladder figure

#### Scenario: rows link to the line pages

- **WHEN** a visitor follows a ladder row under zh-CN, or under en
- **THEN** it targets the line's official page under `/zh/products/<line>/` or `/products/<line>/` respectively

#### Scenario: naming contract taken verbatim

- **WHEN** the ladder renders a line
- **THEN** its Chinese numeral, contract line name, and character mark match the naming contract verbatim

#### Scenario: non-Chinese locales show English concept names

- **WHEN** the active locale is en, es, fr, or ja
- **THEN** the line-name column renders Base/Lex/Wire/Facet/Constellation and the marks keep their Chinese characters

### Requirement: The shell footer carries brand, contact, mission, and filing statements

The intro landing's footer SHALL carry: (a) the brand block — the two-character mark FACET, the name FACET Facet, and the tagline AI 编辑器的功能集与工具分发市场; (b) a contact block labeled 联系 with the email `1253774197@qq.com` as a `mailto:` link and the phone `17753221425` as a `tel:` link; (c) an entries list — packs market, MCP service catalog, the official facet line page (locale-following, per the ladder rule), and the CLI `npx @finddatatechnology/facet help`; (d) the company mission sentence 寻数科技聚焦AI时代下的文本和数据处理的基础设施建设，致力于推动信息平权，最终促进社会公平。 authored in all five locales (the Chinese text verbatim; en/es/fr/ja translated), rendered as a full-width text line. The filing statements — a copyright line (© 2026 寻数（FindData）· FACET Facet) alongside the ICP filing `粤ICP备2026118740号-1` linking to `https://beian.miit.gov.cn/` and the public-security filing `粤公网安备44030002016558号` linking to the public-security query platform (`https://beian.mps.gov.cn/#/query/webSearch?code=44030002016558`), with no badge image — SHALL render on EVERY view: the full footer block on the intro landing, and a filing-only slim footer (the copyright and both filing links, nothing else) on the tool views (`#/packs`, `#/mcp`, `#/docs`, `#/mine`, `#/curate`). The footer SHALL be static — no state beyond links.

#### Scenario: brand, contact, and entries present

- **WHEN** the intro landing renders
- **THEN** the footer shows the brand block with the tagline, the contact block with the mailto and tel links, and the entries list

#### Scenario: mission sentence in every locale

- **WHEN** the footer renders under zh-CN, or under any other supported locale
- **THEN** the mission sentence renders per locale, with the Chinese text verbatim under zh-CN

#### Scenario: both filing statements are linked

- **WHEN** a visitor opens the intro landing or any tool view
- **THEN** `粤ICP备2026118740号-1` links to the MIIT filing site and `粤公网安备44030002016558号` links to the public-security query platform on that view

#### Scenario: the slim footer carries only the filing line

- **WHEN** a tool view renders its footer
- **THEN** it contains the copyright line and both filing links and no brand, contact, entries, ladder, or mission content

### Requirement: The shell header carries a locale switcher

The shell header SHALL expose a locale switcher over the five supported locales (en, zh-CN, es, fr, ja) labeled with each locale's endonym, reusing the app's existing locale storage so an explicit choice persists across visits; the active locale SHALL be visible in the control.

#### Scenario: switch persists

- **WHEN** a visitor switches the locale
- **THEN** the shell re-renders in that locale and a reload keeps it

#### Scenario: explicit choice beats browser detection

- **WHEN** a stored locale exists and the browser language differs
- **THEN** the stored locale is used

### Requirement: Client walkthroughs are verified against real environments

Every harness in the harness catalog SHALL carry a walkthrough record in its deep guide, verified against a real environment: a real console-minted caller key through `connect`, a real `install --write-mcp` landing skills in the target's directory and the native MCP config in the target's shape (byte-verified), and a real end-to-end round in which the harness calls a facet MCP tool and the returned value matches an independent direct read (双读数). Where a harness has no headless entry, the walkthrough SHALL run the real client through a logged-in browser session rather than downgrading to a config-only claim. Guides SHALL state the honest boundaries discovered by the walkthrough — a pack's MCP references reflect its manifest, connectivity further requires the server healthy and visible to the key's groups, and probes must carry both Accept types.

#### Scenario: A reader trusts the guide's path

- **WHEN** a reader follows a client guide's install and connect steps
- **THEN** the documented skill paths and MCP config shapes match what the CLI actually writes, and the guide records a real turn reading data back

#### Scenario: Boundaries are stated, not hidden

- **WHEN** a pack's MCP reference points at a server that is disabled or invisible to the caller's groups
- **THEN** the guide explains the resulting 405/401 honestly instead of implying misconfiguration of the client

### Requirement: The facet CLI carries an honest update path

The CLI SHALL record each install locally (`installed.json` under the facet home: pack id, name, target, scope, project, version, time, and the marketplace base it was installed from) and SHALL offer `facet update [packRef] [--target]`: with no argument every recorded install refreshes; with a pack reference only that pack. Each refresh SHALL fetch the pack's latest published version — an unchanged version reports `已最新` and changes nothing; a newer version rewrites the skill snapshot through the install write path (identical bytes to a fresh install) and reports `v旧 → v新`. A pack that no longer resolves (unpublished, private, gone) SHALL report honestly per pack without aborting the rest. Updating SHALL carry no subscription semantics — it is a snapshot re-fetch, exactly like install.

A refresh SHALL read from the base recorded with that install, not from a global default: an install taken from a self-hosted marketplace SHALL keep updating from that marketplace, and `--base` SHALL override the recorded value for that run. A recorded install whose base is absent (written by an older CLI) SHALL fall back to the official marketplace and say so in its report, rather than silently switching markets.

#### Scenario: A stale install refreshes with version reporting

- **WHEN** a recorded install sits at v2 and the pack's latest is v3, and the deployer runs `facet update`
- **THEN** the skills directory rewrites to v3's snapshot, the record moves to v3, and the output names the pack with `v2 → v3`

#### Scenario: Current installs are a no-op

- **WHEN** every recorded install already matches the latest published version
- **THEN** update reports `已最新` per pack and writes nothing

#### Scenario: A vanished pack never blocks the rest

- **WHEN** one recorded pack no longer resolves
- **THEN** that pack reports its failure honestly and the remaining installs still refresh

#### Scenario: A self-hosted install updates from its own market

- **WHEN** a pack was installed with `--base https://facet.example.internal` and the deployer later runs `facet update` with no `--base`
- **THEN** the refresh resolves against `https://facet.example.internal` and no request reaches the official marketplace

#### Scenario: A legacy record names its fallback

- **WHEN** a recorded install carries no base because an older CLI wrote it
- **THEN** update uses the official marketplace and the per-pack report says the base was defaulted

### Requirement: Client capabilities are stated as a verified matrix

The facet surface SHALL publish a client-capability matrix — per harness: the catalog id, the install-facet cells (user-level and project-level skill installation, user-level and project-level MCP config writing, marketplace form availability, LLM-config write path), the update path, and the verified tier for install and for execute — with each cell traced to the canonical harness catalog, never invention. The matrix SHALL render in the docs view from the same catalog record as the command tables, so drift fails tests. A smoke script SHALL verify the CLI side periodically (isolated-home installs per target with the native config shapes asserted), and the end-to-end verification rig SHALL drive every runnable harness through a real turn (openspec: harness-catalog), so the matrix's tiers are evidence-backed rather than hand-typed.

Every deep-link target the docs view emits SHALL resolve: the matrix's own deep link and every per-client guide link SHALL be addresses that exist in the public repository, and a link that cannot resolve SHALL fail a test rather than ship. The docs view SHALL state the self-hosted install form (the `--base` flag) alongside the official-market form, so a self-hoster following the page does not silently install from the official marketplace.

#### Scenario: The docs view answers "can it" at a glance

- **WHEN** a visitor opens the docs view's install section
- **THEN** the capability matrix renders one row per catalog harness with its tiers and cells taken from the catalog record, and the deep guides carry the per-client evidence

#### Scenario: The smoke catches a shape drift

- **WHEN** the CLI's write path for any target changes shape (file location or entry form)
- **THEN** the smoke script's assertion for that target fails, forcing the catalog, the matrix and the guides to move with the code

#### Scenario: A dead deep link fails a test

- **WHEN** a docs-view link points at a guide path that is absent from the public repository
- **THEN** a repository test fails naming that path, instead of the visitor meeting a 404

#### Scenario: Self-hosted install form is on the page

- **WHEN** a visitor reading the install section runs a self-hosted facet
- **THEN** the page shows the `--base` form next to the official form, and the command it shows resolves against their own host

### Requirement: Self-hosted deploy surfaces degrade to official-market guidance

The pack deploy surface on any instance SHALL probe the instance's serving capability before offering deployment: when agent serving is not configured (the self-hosted shape), the surface SHALL render a guidance panel — the pack's agents belong on the official marketplace, with links to the marketplace and the creation guide, and an honest note that self-hosting the serving stack is possible — and SHALL NOT show the deploy form nor surface internal configuration errors. On an instance with serving configured, the deploy form renders exactly as before. A capability probe endpoint SHALL answer the question honestly both ways, and a deploy attempt that races the probe (the not-configured 503) SHALL land on the same guidance panel rather than a raw error.

#### Scenario: The self-hosted shape guides, never errors

- **WHEN** a visitor opens a serving pack's detail on an instance without agent serving
- **THEN** the deploy section renders the official-market guidance panel with marketplace and creation-guide links, no deploy form, and no internal environment names

#### Scenario: The official shape is unchanged

- **WHEN** the same pack detail opens on an instance with serving configured
- **THEN** the deploy form renders exactly as before the guidance existed

#### Scenario: The race lands on guidance too

- **WHEN** a deploy click slips through before the probe answers and the server refuses with its not-configured status
- **THEN** the panel appears in place of the raw error message

### Requirement: One identity provider, three arrival channels

The facet service SHALL authenticate direct visitors via OIDC authorization-code flow against the same identity tenant 壹座 uses — same users, same organizations, same creator groups — issuing its own session cookie scoped to the facet domain; SHALL accept proxy-forwarded verified identity from 壹座 as the second channel; and SHALL accept a paired device's verified app token (the device-pairing surface mounted on the facet service) as the third. A user SHALL be one identity across all channels: publishing, subscriptions, and deployment ownership are recorded under one key regardless of arrival surface.

#### Scenario: Same user publishes from either surface

- **WHEN** a creator publishes a pack on the facet domain and later subscribes to another pack through 壹座's embedded surface (or vice versa)
- **THEN** both actions are recorded against the same identity, and creator gating applies identically on both surfaces

#### Scenario: Silent sign-in on the facet domain

- **WHEN** an already-authenticated 壹座 user initiates login on the facet domain
- **THEN** the OIDC flow completes via the shared tenant without a credential prompt

#### Scenario: A paired device token publishes on the facet domain

- **WHEN** a CLI publishes through the facet domain with an app token whose account identity is in a creator group
- **THEN** the publish is recorded under that account identity and passes exactly the same creator gating, manifest validation, and rate limiting as a web-session publish

### Requirement: The self-host funnel carries a verified acceptance case card

The funnel's full journey — self-hosted publish, official listing via the CLI bridge, 万星 catalog deploy with a bound deployer billing key, a real external-caller turn settled in real money, and the deployer share landing in the earnings ledger — SHALL be verified end to end against production at least once per roadmap phase, and the record SHALL live as a case card under docs/ecosystem/ with per-hop evidence (commands, responses, ledger rows), the identity topology (author/deployer/caller and why caller≠deployer holds), and honest boundaries (the share is the deployer earnings ledger per ADR-0022 — there is no separate author ledger; earnings offset consumption, no withdrawal in v1).

#### Scenario: A self-hoster can trust the funnel story

- **WHEN** a self-hoster reads the case card and repeats its hops
- **THEN** each documented command and response matches production behavior, because every hop was recorded from a real run, not composed

#### Scenario: Boundaries are stated, not implied

- **WHEN** the case card reaches the earnings hop
- **THEN** it states plainly that the share accrues to the deployer (the pack author earns by deploying their own pack, or not at all in v1) and that earnings offset consumption rather than withdrawing

### Requirement: Shell views carry a complete state contract

Every facet-shell view that loads async data (`#/packs`, `#/mcp`, `#/mine`, `#/curate`) SHALL render three distinct states: a loading state (a structural skeleton matching the loaded layout, never a bare text line), an empty state (guidance toward the next action, not a blank region), and an error state (the failure named plus a retry affordance). The intro view (`#/`) keeps its fully static contract unchanged. Motion SHALL be limited to state feedback, list entrance (≤200ms), and affordance transitions (≤150ms), and `prefers-reduced-motion: reduce` SHALL disable displacement and entrance animations while keeping state color changes. User-visible copy in shell views SHALL render through i18n keys in all five locales (en, zh-CN, es, fr, ja) — no inline bilingual or hardcoded strings.

#### Scenario: skeleton replaces the bare loading line

- **WHEN** `#/mine` or `#/curate` data is in flight
- **THEN** a structural skeleton renders in place of the loaded content, with no bare "加载中… / Loading…" text anywhere

#### Scenario: error state offers retry

- **WHEN** the market or catalog API call fails on a shell view
- **THEN** the view names the failure and offers a retry affordance instead of staying blank or spinning

#### Scenario: reduced motion strips animation, keeps state

- **WHEN** the OS signals `prefers-reduced-motion: reduce` and a shell view renders
- **THEN** entrance and displacement animations are absent while skeleton/loading indicators still render

#### Scenario: no hardcoded copy in shell views

- **WHEN** the shell renders in any of the five locales
- **THEN** every user-visible string resolves from the locale files — no bilingual inline pairs or untranslated literals

### Requirement: The intro path figure renders as a true graphic

The intro view's install-path figure SHALL render as a structured graphic (nodes and directional connections), not ASCII text lines, while keeping every existing facet-platform constraint: fully static, no live data, copy from i18n keys in all five locales, facts verifiable at build time, and the CLI command single-sourced.

#### Scenario: paths read as a diagram

- **WHEN** the intro view renders
- **THEN** the creator→market→壹座 and market→CLI install paths appear as connected nodes with directional links, legible at mobile widths

#### Scenario: the graphic stays static and keyed

- **WHEN** the path figure renders under any locale or API outage
- **THEN** it renders identically with no loading state and all its labels resolve from locale keys

### Requirement: One container grid spends the viewport

The facet web shell SHALL lay every view on a single shared container grid so that no view wastes the viewport while a sibling fills it. Content views (intro, docs) SHALL fill the container with a two-part composition — navigational rail plus reading measure — rather than a narrow measure centered with unused margins on both sides, and their reading measure SHALL stay within a comfortable line length. Listing surfaces (packs market, curation board, creator console) SHALL use the project's existing responsive ladder so entries tile in multiple columns on wide viewports instead of one full-width column. The three-pane creation face SHALL spend the available width and SHALL NOT stack redundant chrome above its own toolbar. At narrow viewports every view SHALL collapse to a single column with no page-level horizontal scrolling.

Collapsing to a single column SHALL be stated in the grid itself, not left to the implicit column the browser derives before the first responsive breakpoint: a grid that names only `sm:`/`md:`/`lg:` column counts renders its implicit columns at the widest child's minimum content width, which on the market and catalog surfaces reaches beyond the viewport. Every listing grid SHALL therefore declare a single-column base, and every grid child that holds text SHALL be allowed to shrink below its minimum content width.

A reading measure SHALL be bounded by character count, not by the container: the detail page's prose column SHALL NOT exceed a comfortable line length merely because the viewport is wide.

#### Scenario: a wide viewport is tiled

- **WHEN** the packs market renders at a viewport of 1920px
- **THEN** pack entries appear in at least three columns, and no entry's text line spans the full container width

#### Scenario: content views fill the container

- **WHEN** the intro or the docs view renders at a viewport of 1920px
- **THEN** the content occupies the shared container with a rail beside the reading measure, rather than a narrow centered column with unused margins on both sides

#### Scenario: the creation face has one header

- **WHEN** a viewer opens `#/studio`
- **THEN** exactly one row of shell/face chrome appears above the three-pane work area, and the work area uses the remaining width

#### Scenario: narrow viewports stay usable

- **WHEN** any view renders at a viewport of 375px
- **THEN** content collapses to a single column and the page does not scroll horizontally

#### Scenario: every listing view collapses at the narrowest breakpoint

- **WHEN** the entry view, the packs market, or the catalog renders at a viewport of 390px
- **THEN** the document's scroll width equals its client width on each of the three views, in each of the five locales

#### Scenario: the detail prose keeps a readable measure

- **WHEN** the pack detail page renders at a viewport of 1440px
- **THEN** its prose column stays within a comfortable character count and is narrower than the full container, while code blocks remain horizontally scrollable

### Requirement: Navigation names modules by the viewer's task

The shell SHALL name each module by the task the viewer performs there, in the viewer's own locale,
and SHALL NOT present an untranslated term or an internal architecture term as a user-facing label.
Each concept SHALL carry exactly one name across the shell: the tab label, the view's own title, and
every reference from the docs view SHALL agree. The canonical label set is: intro `介绍`, packs
market `智能体市场`, material catalog `素材目录`, docs `使用指南`, creation face `创作台`, creator
console `我的发布`, curation board `内容运营`; the English source names are the same concepts in
English, and the remaining target locales SHALL translate them rather than carry the English word. A
label SHALL NOT be reused for two different concepts (the viewer's published packs and 壹座's
installed agents SHALL NOT share a name).

The `智能体` word SHALL NOT label a browsing list. Browsing lists name their species by the species'
own name (`功能集`, `生态技能`, `MCP 服务`, `AI 分身`, `官方数据锚`); `智能体` names either the
trading view (`智能体市场`) or a running instance, both of which are about obtaining or serving
rather than finding.

#### Scenario: no latin-only or jargon labels in a translated locale

- **WHEN** the shell renders in zh-CN, es, fr, or ja
- **THEN** no entry label is an untranslated English product word and no label is an internal architecture term

#### Scenario: one concept keeps one name

- **WHEN** the docs view refers to the author surface or the creation face
- **THEN** it uses exactly the label the corresponding entry uses

#### Scenario: locales stay in parity

- **WHEN** the five locale bundles are compared for shell labels
- **THEN** every shell label key exists in all five, and no non-English bundle still carries the English source string (a word the target language uses identically is recorded as a cognate, not accepted silently)

#### Scenario: installed agents are not re-named

- **WHEN** the shell presents the viewer's authored packs
- **THEN** the label differs from the name 壹座 uses for the viewer's installed agents

#### Scenario: the catalog label names the set, not one species

- **WHEN** the catalog entry label is rendered in any locale
- **THEN** it names materials as a set rather than naming only MCP servers and skills

#### Scenario: 智能体 labels trading or running, never a browsing list

- **WHEN** a browsing list presents the pack species
- **THEN** it is labelled `功能集`, and `智能体` appears only on the trading view's name or on a running instance

### Requirement: FACET 提供团队控制台分享页

FACET SHALL 提供团队控制台分享页 `/t/:slug`，按 slug 解析到一支已公开该控制台的团队，并 SHALL 经平台的单一公开读数端点（`surface=share`）取数。FACET SHALL NOT 复制团队数据、SHALL NOT 直连团队的库、SHALL NOT 对该页提供任何写路径（启动/暂停/派发/拍板应答一律不在分享面出现）。

团队控制台 SHALL 是**可选面**：平台的读数端点不可达时，该页 SHALL 呈现"控制台暂不可用"的诚实降级，并 SHALL NOT 影响 FACET 的市场面——包浏览、详情、技能下载与直接 OIDC 登录在千座全停时 SHALL 仍按 `facet-platform` 既有独立性要求工作。

slug 未公开、团队不存在或团队已归档时，该页 SHALL 返回 404 语义的"未公开"页面，且 SHALL NOT 泄露团队存在性以外的任何信息。

#### Scenario: 分享页只读

- **WHEN** 访客打开 `/t/<slug>` 并完成取数
- **THEN** 页面呈现 `surface=share` 的块，且页面内不存在任何启动、暂停、派发或拍板应答的入口与请求

#### Scenario: 千座停机时市场面不受影响

- **WHEN** 千座全部进程停止，访客先打开 `/t/<slug>` 再打开市场页
- **THEN** 分享页呈现"控制台暂不可用"，市场页的浏览、详情与技能下载照常工作

#### Scenario: 未公开的团队不泄露

- **WHEN** 访客请求一个未公开控制台或已归档团队的 slug
- **THEN** 返回"未公开"页面，响应内不含团队名、成员或任何块数据

### Requirement: 登录完成后落在用户的工作面

FACET 的登录完成落地 SHALL 由发起登录的入口决定，MUST NOT 一律落回介绍页。

外壳上**主动发起**的登录（页头的「登录」按钮、账号菜单里指向登录的条目）SHALL 携带同源返回路径，指向已登录用户的默认工作面（创作台 `#/studio`）。**因某个动作被迫**发起的登录（例如订阅/安装时被要求先登录）SHALL 携带该动作所在的地址，完成后回到该地址，MUST NOT 跳到工作面而丢掉用户原本的意图。

返回路径 SHALL 沿用既有的同源校验（相对路径、单个前导斜杠、非同源绝对地址降级为根），MUST NOT 因本要求放宽任何一条。

当该部署未启用直登（登录通道不可用）时，登录入口 MUST NOT 出现；因此「登录后落工作面」在那种部署里不适用，且 MUST NOT 表现为一个指向不可达工作面的死链。

#### Scenario: 主动登录落在创作台

- **WHEN** 未登录访客点击页头的「登录」
- **THEN** 登录完成后落在创作台视图，而不是介绍页

#### Scenario: 被动登录回到原处

- **WHEN** 未登录访客在某个 pack 的详情里触发订阅，被要求先登录
- **THEN** 登录完成后回到触发订阅的那一页，而不是被送到创作台

#### Scenario: 非同源返回路径被降级

- **WHEN** 登录请求携带一个其他主机的返回地址
- **THEN** 该地址被降级为站点根，MUST NOT 发生跳往其他主机的重定向

### Requirement: 已登录访客在门面页得到进入工作面的入口

已登录访客打开 FACET 的公开门面（介绍视图 `#/`）时，该页 SHALL 提供一个显眼的「进入创作台」主入口。

该页 MUST NOT 在未声明意图的情况下自动把已登录访客重定向离开——`#/` 是 FACET 的公开地址，登录状态不改变它的意义（收藏或分享该地址的访客看到的仍是同一页）。

该入口 SHALL 只在登录状态已确认时出现；登录状态尚未确认时 MUST NOT 先渲染一个随后消失的入口（那会让页面在加载中闪一次）。

#### Scenario: 已登录访客看到主入口

- **WHEN** 已登录访客打开 FACET 根地址
- **THEN** 介绍页照常渲染，并显示一个指向创作台的主入口

#### Scenario: 不强制跳走

- **WHEN** 已登录访客直接访问 `#/`
- **THEN** 页面停在介绍视图，MUST NOT 未经用户动作即跳转到创作台

#### Scenario: 登录态未知时不闪

- **WHEN** 页面刚加载、身份探测尚未返回
- **THEN** 不渲染「进入创作台」入口；身份确认后才出现

### Requirement: The facet service is the supply domain's canonical public address

The facet service's public domain SHALL be the supply domain's canonical front door: every product surface
of the supply domain — front hall, storefront, material catalog, docs, studio, console, and the machine
surfaces — SHALL be reachable under it, and it SHALL be the address named in any published material link,
CLI output, or client documentation. A second hostname SHALL NOT be presented as an equivalent product
address; compatibility hostnames exist only as redirects or as the execution plane's own host.

Brand strings served by the facet service SHALL name the facet product; no surface it serves SHALL carry a
second product's brand.

#### Scenario: One published address

- **WHEN** any generated material link, CLI output, or client document names where the supply domain lives
- **THEN** it names the facet service's canonical domain, not a compatibility hostname

#### Scenario: The front door survives 壹座 being down

- **WHEN** every 壹座 process is stopped and a visitor opens the canonical front door
- **THEN** the front hall, the storefront, the material catalog and the machine surfaces all serve, with no
  dependency on 壹座

### Requirement: The material catalog is one page, loaded one species at a time

The shell SHALL present every material species in **one** catalog view at `#/catalog`, addressed by species tabs — with search and per-species counts. It SHALL NOT split the species across two different views with two different presentations and two different data paths.

The set of species tabs SHALL be exactly the species this deployment can actually list. A species whose endpoint this shell does not serve SHALL NOT appear as a tab, and prose SHALL NOT name a species count larger than the tab row. A species that exists only on the 壹座 surface SHALL NOT be counted on the facet surface.

The catalog SHALL load **one species at a time**: selecting a species tab fetches that species' own endpoint and nothing else. The 全部 tab SHALL NOT fetch the full inventory; it SHALL present each species' count and a short preview, and route the viewer into the species they choose. This bound is a requirement, not an optimisation: an unbounded catalog once rendered 822 cards inline and pushed the page to 32,600px — forty viewports — burying every section below it.

The 全部 tab SHALL, for each species, present something a viewer can decide on — that species' one-sentence description, its count, and up to three preview entries drawn from a static export artifact. Preview entries SHALL be read from that artifact, never by fetching a species' inventory from the 全部 tab. A species with no preview data SHALL render its name and description only; the shell SHALL NOT fabricate a preview entry.

A preview entry SHALL carry the material's display name and one sentence describing it. That sentence SHALL come from the material's own declared copy — the pack's promise, or another species' summary — and SHALL NOT be generated by the shell.

A material that has a **depth view** (its own tool surface, licence and tier) SHALL be reachable into that depth from its card in the catalog. A catalog that lists a species but cannot reach its depth SHALL NOT be considered complete for that species.

The catalog SHALL keep three invariants the previous surfaces had:

- **every species is present** — a species appearing in the supply enumeration appears here;
- **admission is each species' own** — the catalog SHALL NOT invent or restate an admission rule, and an entry a viewer may not see MUST NOT be listed for that viewer;
- **never an empty list while a source answers** — a failed fetch renders an explicit error, never a blank grid that reads as "this species has nothing".

The retired `#/mcp` address SHALL redirect to `#/catalog`, and any address that used to open the MCP catalog SHALL keep resolving to a view that lists MCP servers.

The species names used by the tabs SHALL be the same names the species' own descriptions and the intro view use. One species SHALL NOT carry two different words on two surfaces of the same shell.

A species whose entries differ sharply in browsing value (a small set of sources beside a large set of individual data points) SHALL present the browse-worthy subset by default and fold the remainder behind an affordance that states its total. Folding SHALL NOT cut the data face: the species' endpoint continues to return every entry, and the machine surfaces are unaffected.

Where two species stand in a **staged relationship** — the same material as something obtainable and as something already running — the catalog SHALL state that relationship in one sentence next to the species. It SHALL NOT leave a reader to infer whether the two are duplicates, and it SHALL NOT merge them: the running stage carries runtime state the obtainable stage does not.

Every species tab SHALL carry a **readable one-sentence description** of what that species is. A species whose description is absent SHALL NOT be rendered as a bare label: a reader encountering an unfamiliar species name must be able to learn what it means without leaving the view.

#### Scenario: one catalog carries every species

- **WHEN** a viewer opens `#/catalog`
- **THEN** every species in the supply enumeration has a tab, and each tab lists that species' own entries
#### Scenario: a species tab fetches only its own source

- **WHEN** a viewer selects a species tab
- **THEN** only that species' endpoint is fetched
#### Scenario: the 全部 tab does not load the whole inventory

- **WHEN** a viewer opens the 全部 tab
- **THEN** the catalog shows per-species counts and previews without fetching the full inventories
#### Scenario: a depth-capable material reaches its depth

- **WHEN** a species that declares a depth view lists an entry
- **THEN** the entry's card reaches that depth view
#### Scenario: an invisible entry stays invisible

- **WHEN** an entry is not visible to the requesting viewer
- **THEN** the catalog does not list it
#### Scenario: a failed fetch is an error, not an empty species

- **WHEN** a species' source fails to answer
- **THEN** the catalog renders an explicit error for that species, never a blank grid
#### Scenario: the retired address still resolves

- **WHEN** a viewer opens the retired `#/mcp` address
- **THEN** it resolves to a view that lists MCP servers

#### Scenario: every species explains itself

- **WHEN** a viewer opens any species tab
- **THEN** the tab carries a one-sentence description of that species, never an absent string

#### Scenario: a staged relationship is stated, not inferred

- **WHEN** the catalog presents a species that is the running stage of another species' material
- **THEN** the catalog states that relationship in one sentence beside the species
- **AND** the two species remain separate tabs, each keeping its own state

#### Scenario: a low-value tail folds without cutting the data

- **WHEN** a species mixes a small browse-worthy subset with a large tail of individual entries
- **THEN** the catalog lists the subset by default and folds the tail behind an affordance naming its total
- **AND** the species' endpoint still returns every entry

#### Scenario: one species, one name

- **WHEN** a species' name appears in the tab row, in its description, and in the intro view
- **THEN** all three use the same word

#### Scenario: the tab row is the counted set

- **WHEN** a deployment's shell serves five species endpoints while the supply enumeration names six
- **THEN** the tab row carries five tabs and the page prose says five, not six

#### Scenario: the 全部 card carries a fact

- **WHEN** a viewer opens the 全部 tab
- **THEN** each species card carries that species' description or a preview entry, not only an instruction to open it

#### Scenario: preview entries come from the export artifact

- **WHEN** the 全部 tab renders preview entries for a species
- **THEN** every entry it shows is present in the static artifact the shell already fetched, and no species inventory request is made

#### Scenario: a species with no previews shows none

- **WHEN** the export artifact carries no preview entries for a species
- **THEN** that species' card shows its name and description and no preview block, and no placeholder entry is invented

### Requirement: The entry page's height is bounded

The shell's entry view SHALL stay readable as an introduction: its total height SHALL be bounded by its own narrative and SHALL NOT grow with the size of the inventory. An inventory embedded in the entry view SHALL be a bounded preview that routes into the catalog, never the full list.

This requirement exists because the entry view once embedded the full gallery: 822 cards rendered inline, the document reached 32,600px, and the sections below the gallery — how supply works, the product introduction, who it is for — sat between 31,000px and 33,000px, where no visitor reaches them.

The entry view MAY carry at most one live preview of the inventory, bounded in item count and drawn from a static export artifact. That preview SHALL be a fixed maximum of three entries regardless of inventory size, and SHALL NOT be the catalogue's list. When the artifact is unreachable the entry view SHALL fall back to its non-live form and SHALL NOT render an error, a spinner that never resolves, or a blank gap.

#### Scenario: the entry view does not grow with the inventory

- **WHEN** the inventory grows by any amount
- **THEN** the entry view's height is unchanged, and the added materials appear only in the catalog

#### Scenario: the narrative below the preview is reachable

- **WHEN** a visitor scrolls the entry view
- **THEN** every narrative section is reachable within a bounded number of viewports, and none is pushed out of reach by an embedded list

#### Scenario: the live preview stays three entries

- **WHEN** the inventory holds 142 materials
- **THEN** the entry view's preview shows at most three, and its height matches the same preview with 10 materials

#### Scenario: an unreachable artifact degrades quietly

- **WHEN** the export artifact cannot be fetched
- **THEN** the entry view renders its non-live form for that section, with no error message and no empty container

### Requirement: Browsing and trading are two views, and each names what it does

The shell SHALL separate **finding a material** from **obtaining it**, and SHALL place them
unambiguously:

- The **catalog** (`#/catalog`) is the browsing view. It lists every species. Opening a material
  from the catalog SHALL take the viewer to that material's **detail address** within the same
  shell, and the catalog's own state (species tab, search term, page) SHALL survive the round trip
  so the viewer returns where they left. The catalog MUST NOT perform a write: no subscribe, no
  install, no deployment.
- The **packs market** (`#/packs`) is the trading view. Subscribe, install, installed-version
  comparison and deployment bindings SHALL live there and nowhere else.

A pack's detail SHALL be a **single address** shared by both views (`#/packs/<id>`), carrying no
origin parameter. Whether that address offers trading actions SHALL follow **the viewer's session**,
not the view it was reached from: a signed-in viewer gets subscribe and install; a visitor without a
session reads the same detail and is told that signing in enables them. Read-only is therefore a
property of being anonymous, not a property of arriving from the catalog.

A material species SHALL NOT be named by two different labels in the two views when the labels imply
different things. Specifically: the catalog's pack column SHALL be labelled `功能集` (the species'
own name, matching the material narrative's card for that species), and `智能体` SHALL be reserved
for the trading view and the serving plane's instances. One word SHALL mean one thing.

#### Scenario: a pack opens in place, read-only

- **WHEN** an anonymous visitor opens a pack's card from the catalog
- **THEN** the pack's detail renders at its own address within the shell, showing its contents and version history read-only, and no subscribe, install or deploy request is issued

#### Scenario: the catalog offers the trading path

- **WHEN** an anonymous visitor is reading a pack's detail reached from the catalog and wants to obtain it
- **THEN** the detail says that signing in enables subscribing and installing, and names the packs market as where those happen

#### Scenario: the catalog never writes

- **WHEN** any catalog view is used
- **THEN** no request that creates, changes or removes a subscription, an install or a deployment is issued from it

#### Scenario: the trading view keeps its whole job

- **WHEN** a visitor opens the packs market
- **THEN** subscribe, install, installed-version comparison and deployment bindings all work there as before

#### Scenario: one word, one thing

- **WHEN** the catalog and the packs market both present the same species
- **THEN** the catalog labels it `功能集` and the market keeps its own `智能体市场` name — neither view calls the other's job by its own word

#### Scenario: the catalog's place survives the round trip

- **WHEN** a visitor narrows the catalog to a species and a search term, opens a material, and comes back
- **THEN** the catalog returns to that species tab and search term, not to an empty first visit

#### Scenario: one address, two states

- **WHEN** a signed-in user and an anonymous visitor open the same pack detail address
- **THEN** both see the same contents, the signed-in one additionally sees subscribe and install, and neither address carries an origin parameter

### Requirement: Tool search spans servers, not just one

The catalog surface SHALL offer a tool search answering over every MCP server the viewer can see, so a person who knows a tool's name or subject but not its server can find it. It SHALL match the raw tool name, the annotated human label and summary, and the stored description, and SHALL serve results under the same visibility rule and locale fallback chain as the card list.

#### Scenario: A tool is findable without knowing its server

- **WHEN** a visitor searches a term that appears only in a tool's label or description on a server whose own card text does not contain that term
- **THEN** the matching tool is returned, naming its server, even though no server card mentions the term

#### Scenario: Search respects visibility

- **WHEN** a server is invisible to the viewer
- **THEN** none of its tools appear in search results, and the result set does not disclose how many matches it contributed

#### Scenario: Search speaks the surface's locale

- **WHEN** the surface locale is English and a matched tool carries an English annotation
- **THEN** the result renders the English human label and summary, not the zh track

### Requirement: A tool search result leads into its server

Each tool search result SHALL name the server the tool belongs to, and selecting it SHALL open that server's depth view with the matching tool already filtered into view. The search SHALL be read-only.

#### Scenario: A result leads into that server's depth

- **WHEN** the visitor selects a search result
- **THEN** that server's depth view opens with its filter set to the matching tool, so the tool is already on screen

### Requirement: A skill card reaches the skill's own depth

A skill listed in the catalog SHALL open a detail panel from its card, carrying the skill's full description, its upstream source repository, author, version, tags, and license when declared — rendered honestly, with an explicit "not declared" mark for any absent field and never an invented value. The panel SHALL NOT require a network request beyond the catalog data already loaded, and SHALL NOT route the reader to another view to learn what the skill is. The listing SHALL remain read-only.

#### Scenario: A skill card opens the skill's detail

- **WHEN** a visitor selects a skill card
- **THEN** a detail panel opens inside the catalog showing that skill's declared description and provenance, without a navigation away from the catalog

#### Scenario: Absent provenance renders honestly

- **WHEN** a skill declares no author, no version, or no license
- **THEN** the panel renders an explicit not-declared mark for that field rather than an empty area or a placeholder value

### Requirement: Catalog entries carry the material's own name

Every catalog card SHALL show the material's display name, drawn from that species' authoritative read face and rendered in the reader's current locale. A card whose title is a machine identifier SHALL NOT be rendered. For a pack the authoritative read face is the market listing projection, so the same pack reads identically in the catalog and in the market.

#### Scenario: A pack card names the pack, not its id

- **WHEN** a viewer opens the catalog's pack species tab
- **THEN** every card's title is the pack's display name, and no card's title is the pack's identifier

#### Scenario: One material carries one name

- **WHEN** the same pack is listed in the catalog and in the market
- **THEN** both surfaces show the same name for it

#### Scenario: Counts and admission do not change

- **WHEN** the catalog's species tabs render after this requirement takes effect
- **THEN** each tab's count and its listed entries are the same set the tab listed before, and every depth-capable entry still reaches its depth view

### Requirement: Catalog entry copy follows the reader's locale

Every catalog card's one-sentence description SHALL be rendered in the reader's current locale. For a species whose copy rides a five-locale annotation, the card SHALL resolve that locale before falling back to the Chinese track, and SHALL NOT read a top-level field the annotation supersedes. A card whose copy is in a different language from the requested locale SHALL NOT be rendered when that species' read face carries the requested locale.

#### Scenario: A localized card renders localized copy

- **WHEN** a viewer opens the catalog in a non-Chinese locale for a species whose read face carries that locale
- **THEN** the card's name and description render in that locale

#### Scenario: One card never mixes languages

- **WHEN** a card renders in a locale its species' read face covers
- **THEN** both its name and its sentence are in that locale

### Requirement: The detail page reads as a document

The pack detail page's heading structure SHALL be continuous — a section heading SHALL NOT skip a level below the page's own title — so the document outline reflects the reading order. Its outline rail SHALL remain available to the reader while the prose scrolls, so that a reader deep in the page can still reach another section without scrolling back. Horizontal overflow of the shell's own chrome SHALL NOT be introduced by the rail at narrow viewports, where the rail is not rendered at all.

#### Scenario: the outline stays reachable while reading

- **WHEN** a viewer scrolls the detail page past the first viewport at a viewport of 1440px
- **THEN** the outline rail is still visible and each of its entries jumps to its section

#### Scenario: section headings nest directly under the page title

- **WHEN** the detail page renders any of its sections
- **THEN** every section heading is one level below the page's own title, with no skipped levels in the document outline

### Requirement: FACET 提供试用对话面

FACET SHALL 提供试用对话面（整页或面内副驾壳），用于把市场/领域入口的试用落到真实回合；匿名或无运行条件时 SHALL 如实降级并给出下一步。MUST NOT 以 `onOpenChat={null}` 静默关闭装包后的下一步。

#### Scenario: 匿名访客可得到诚实结果
- **WHEN** 匿名访客在 FACET 点击某个试用入口
- **THEN** 要么进入受限的真实试用，要么看到明确的登录/去运行域说明，MUST NOT 无反应

#### Scenario: 与壹座同形
- **WHEN** 同一 agent 的试用回合在 FACET 与壹座显示
- **THEN** 气泡、活动组与问询卡同形，仅宿主栏与强调色不同

### Requirement: The entry page's first screen states what it is and who it serves

The entry view (`#/`) SHALL, within its first screen (the content visible at 1280x800 and at 390x844 without scrolling), state in plain language what this marketplace is and who it serves. It SHALL NOT open with an internal mechanism term as its headline, lead, or primary action.

#### Scenario: first screen answers what and who

- **WHEN** a first-time visitor opens the facet domain at 1280x800
- **THEN** before scrolling they can name what the site is and who it is for

#### Scenario: no bare mechanism term opens the page

- **WHEN** the first screen renders in any of the five locales
- **THEN** its headline, lead, and primary action contain no internal mechanism term used without a plain-language explanation

### Requirement: The entry page's first screen carries one session-aware primary action

The entry view (`#/`) SHALL present exactly one primary action on its first screen. The action SHALL follow the confirmed session state: an anonymous visitor is led into browsing (catalog or market); a signed-in visitor is offered the studio, consistent with the existing signed-in entry requirement.

#### Scenario: the primary action follows the session

- **WHEN** the first screen renders for an anonymous visitor and again for a signed-in visitor
- **THEN** the anonymous primary action leads into browsing, and the signed-in primary action offers the studio

#### Scenario: the action does not flash before identity is known

- **WHEN** the identity probe has not yet answered
- **THEN** no primary action that depends on the session is rendered until it resolves

### Requirement: Narrative copy introduces mechanism terms in plain words

Where the entry or docs narrative uses an internal mechanism term (for example species, supply mechanism, cell isolation, orchestration edge, acceptance assertion, version snapshot), the view SHALL first state that term's plain-language meaning before or where it is used. An internal mechanism term SHALL NOT be the only thing a reader meets at the top of a section.

#### Scenario: a mechanism term arrives with its meaning

- **WHEN** a section of the entry or docs view uses an internal mechanism term
- **THEN** the same view states in plain words what it means before the reader must act on it

#### Scenario: no unexplained term-only heading

- **WHEN** the entry or docs view renders a section heading
- **THEN** the heading is a plain-language phrase, and any mechanism term appears inside explained body copy

### Requirement: The entry page separates the human track from the machine track

The entry view SHALL place machine-facing reading aids (the site index, the structured catalog, the A2A service endpoint) inside a region explicitly labeled as being for machines or AI readers. That region SHALL be visually distinct from the human narrative and SHALL NOT occupy the first screen.

#### Scenario: machine aids sit in a labeled region

- **WHEN** a visitor scrolls the entry view
- **THEN** the machine-facing reading aids appear together under an explicit machine-reader label, separate from the human narrative

#### Scenario: the first screen stays human

- **WHEN** the first screen renders
- **THEN** no machine-facing reading aid (site index, structured catalog, A2A endpoint) appears within it

### Requirement: The entry page's human install path agrees with the docs' first citizen

The entry view's narrative for how a human obtains a material SHALL present 壹座 one-click subscribe-and-install (no command line) as the primary human path, and the editor CLI as the developer path. This ordering MUST agree with the install section of `#/docs`, which leads with 壹座.

#### Scenario: 壹座 leads the human obtain story

- **WHEN** the entry view explains how a person obtains and uses a material
- **THEN** 壹座 one-click install (no command line) is presented as the primary human path, ahead of the editor CLI

#### Scenario: entry and docs agree on the order

- **WHEN** the entry view's human obtain path and the docs install section are compared
- **THEN** both lead with 壹座, and neither presents the command line as the only human path

### Requirement: The entry page carries a static start-here sequence

The entry view SHALL carry an ordered start-here sequence of at most four steps, each step linking to the destination where that step is performed (for example: browse the catalog, open a material, use it in 壹座, sign in to create). The sequence SHALL be fully static — no first-run local state, no live fetch — and SHALL NOT violate the entry view's existing static-narrative and bounded-height constraints.

#### Scenario: an anonymous visitor sees an ordered start

- **WHEN** an anonymous visitor reads the entry view
- **THEN** an ordered start-here sequence of at most four steps is present, and each step is an activatable link to its destination

#### Scenario: the sequence stays static

- **WHEN** the catalog and market APIs are unreachable
- **THEN** the start-here sequence renders identically with no loading or error state

#### Scenario: signing in is named, not silently required

- **WHEN** a step's destination needs a session (such as creating a pack)
- **THEN** the step says that signing in enables it, and the other steps remain reachable anonymously

### Requirement: Empty states offer an actionable next step

Every facet-shell async view's empty state (the creator console, the signed-in teams view, and each catalog species) SHALL offer an activatable link to the place where the next action happens, in addition to any explanatory sentence. An empty state MUST NOT consist solely of a passive "nothing here" message. The error-state contract (failure named plus retry) SHALL remain unchanged.

#### Scenario: an empty creator console points to the studio

- **WHEN** a signed-in viewer with no published packs opens the creator console
- **THEN** the empty state offers an activatable link into the studio, not only a "no packs" sentence

#### Scenario: an empty teams view points to team templates

- **WHEN** a signed-in viewer with no teams opens the teams view
- **THEN** the empty state offers an activatable link to team templates in the market or catalog

#### Scenario: an empty catalog species offers a route

- **WHEN** a catalog species has no visible entries for the viewer
- **THEN** the empty state offers an activatable link to where that species is obtained or browsed further

#### Scenario: errors keep their retry

- **WHEN** any of these views fails to load
- **THEN** it names the failure and offers a retry, unchanged from the existing state contract

### Requirement: The catalog names what each species is for

The catalog SHALL state, for the selected species, one plain-language sentence of what that species is and what the reader can do with it, visible before the entry list. This copy SHALL come from i18n keys in all five locales and SHALL NOT claim counts.

#### Scenario: the species explains itself

- **WHEN** a visitor selects a species tab in the catalog
- **THEN** a plain-language sentence naming what that species is and what the reader can do with it renders before the list

#### Scenario: no counts in the explanation

- **WHEN** the species explanation renders
- **THEN** it carries no server, tool, or pack counts

### Requirement: The market's first screen shows content or a truthful state

The packs market (`#/packs`) SHALL present, within its first screen, either real entries or an explicit loading/empty/error state that names what is happening. A shelf of skeleton cards followed by blank space MUST NOT be the resting first impression once the request has settled. When the inventory is empty for the viewer, the empty state SHALL offer an actionable next step.

#### Scenario: settled data fills the first screen

- **WHEN** the market request has completed with visible packs
- **THEN** the first screen shows real entries, not only skeletons and empty space

#### Scenario: loading is bounded and named

- **WHEN** the market request is in flight
- **THEN** a structural skeleton matches the loaded layout and no large unexplained blank region sits below it

#### Scenario: an empty market offers a next step

- **WHEN** the viewer has no visible packs
- **THEN** the empty state offers an activatable path (for example, signing in to publish or browsing another species)

#### Scenario: a failed market names the failure

- **WHEN** the market request fails
- **THEN** the view names the failure and offers a retry

### Requirement: The domains view carries one clear action per card

Each domain card in `#/domains` SHALL carry a single primary action with a distinct label, and the page SHALL establish a visible hierarchy between the line group, the domain name, and the action. Repeating the identical secondary label on every card without a distinct page-level primary action MUST NOT be the only wayfinding.

#### Scenario: one primary action per card

- **WHEN** the domains view renders a line group with several domain cards
- **THEN** each card has exactly one primary action, and the page-level hierarchy is legible at a glance

#### Scenario: labels stay distinct from the page heading

- **WHEN** the page heading and the card actions render together
- **THEN** the card actions do not compete with the page's own title scale

### Requirement: Every detail surface reads as one document

A facet detail surface (pack, domain, MCP server, bench asset, ontology node, gallery item) SHALL present one page title, a bounded reading measure for its prose, and a clear separation between reading and acting. Code blocks and long identifiers MAY scroll horizontally; prose MUST NOT span the full container on wide viewports.

#### Scenario: prose keeps a readable measure

- **WHEN** a detail surface renders at 1440px
- **THEN** its prose column stays within a comfortable character count while code and identifiers remain scrollable

#### Scenario: reading and acting are separated

- **WHEN** a detail surface carries both explanatory prose and actions
- **THEN** the actions are visually distinct from the reading column and do not interrupt it

### Requirement: Every signed-in work surface offers a next step when empty

Each signed-in facet work surface (`#/mine`, `#/curate`, `#/fleets`, the team console) SHALL, when empty or failed, name the state and offer an activatable next step to where the work happens, in addition to any retry. A terminal "nothing here" sentence MUST NOT be the only content.

#### Scenario: an empty work surface routes to its next action

- **WHEN** a signed-in surface has no items
- **THEN** the empty state offers an activatable link to the next action

#### Scenario: a failed work surface keeps recovery

- **WHEN** a signed-in surface fails to load
- **THEN** it names the failure and offers a retry without losing the viewer's place

### Requirement: Facet pages share one shell rhythm

Every facet page SHALL use the shell's single heading scale and one page-level `h1`, the container tier assigned to its surface type, and the shared three-state and motion contract. A page MUST NOT introduce a second page-title scale or a private loading pattern.

#### Scenario: one title scale across pages

- **WHEN** any two facet pages render their page headers
- **THEN** both use the same heading scale and a single `h1` each

#### Scenario: states use the shared kit

- **WHEN** any facet page loads async data
- **THEN** it uses the same skeleton/empty/error shapes as the other facet pages

### Requirement: The intro hero leads with browsing

The facet intro view SHALL make browsing the materials its primary first action, matching the first step of its "从这里开始" sequence. The creator studio entry SHALL remain reachable from the hero but SHALL NOT be the hero's primary call to action. Both entries SHALL be understandable to an anonymous visitor and SHALL resolve their labels from locale keys in all five locales.

#### Scenario: hero action agrees with the starting sequence

- **WHEN** the intro view renders in any of the five locales
- **THEN** the hero's primary call to action leads to the browsing view named in step 1 of "从这里开始", and the creator studio is a secondary entry

#### Scenario: the primary action works without an account

- **WHEN** an anonymous visitor activates the hero's primary call to action
- **THEN** the visitor lands on the browsing view without a login gate or a redirect to a signed-in-only surface

#### Scenario: creation remains discoverable

- **WHEN** the intro view renders
- **THEN** the creator studio entry remains visible and its label states that it is a creation action, distinct from the browsing action

### Requirement: the identity provider runs inside the cheap fleet

Logto and its Postgres SHALL run in the cheap k3s cluster (fd-prod namespace), with the auth domain served through an in-cluster upstream — never through a cross-host mesh hop to a single overloaded machine.

#### Scenario: auth domain survives a heavy node
- **WHEN** any single non-cluster host is under disk or memory pressure
- **THEN** auth.finddatatech.cloud discovery still answers 200 from the cluster

#### Scenario: rollback to the old container
- **WHEN** the migration is rolled back (edge upstream back to the xinru container)
- **THEN** discovery answers 200 within 5 minutes with no data loss
