# Spec Delta

## MODIFIED Requirements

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
