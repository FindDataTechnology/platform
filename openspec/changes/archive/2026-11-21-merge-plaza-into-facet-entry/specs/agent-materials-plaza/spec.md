# Spec Delta

## MODIFIED Requirements

### Requirement: The human face is a five-locale static site with a fixed narrative structure

The plaza's human face SHALL be an entry view rendered by the facet web shell at its hash root `#/`,
serving five locales (zh-CN, en, es, fr, ja) with locale parity enforced by the shell's locale gate.
It SHALL NO LONGER be a standalone static site with its own root path: the supply domain has one
product address, and the entry view is part of that shell, not a second page competing for `/`.

The entry view SHALL present, in order: the material narrative (what a material is, the five
species as one card each with a concrete example); the live material inventory gallery (species
tabs, official/facade badges, category filtering, search, and the per-species counts); the supply
mechanism chain in four segments (publish → obtain → run → serve), each explained from the
material's perspective; the product's team-template and creation-path narrative; and the dual
audience section (human paths and AI paths). No locale SHALL fall back to another locale's text.

The narrative sections SHALL be static; the inventory gallery SHALL be the entry view's one
dynamic region, carrying the freshness semantics the plaza has always had (live refresh on load,
snapshot fallback labeled with its as-of date, never an empty inventory). A viewer MUST be able to
read the whole narrative and reach the rest of the shell with the catalog API unreachable.

#### Scenario: Five locales render complete pages

- **WHEN** a visitor opens the entry view in each of the five locales
- **THEN** every section renders fully in the requested locale, and the locale gate reports key parity across all five

#### Scenario: The narrative reads without a catalog

- **WHEN** the catalog API is unreachable or slow
- **THEN** the narrative sections and the shell navigation render identically, and only the gallery degrades to its snapshot with an as-of date

#### Scenario: The mechanism chain explains infrastructure through materials

- **WHEN** a reader follows the supply mechanism section
- **THEN** each of the four segments states what the mechanism does for the materials (e.g. publish freezes an immutable version snapshot) rather than presenting an architecture lecture

#### Scenario: Hero carries the species inventory

- **WHEN** the entry view loads with a valid catalog
- **THEN** the gallery shows the per-species counts (agents/packs, skills, MCP services, facades, official data) and the tool count, not only a single pack count

#### Scenario: Species tab filters the gallery

- **WHEN** a visitor selects the skills or MCP species tab
- **THEN** the gallery narrows to that species and the other species' cards are hidden, with counts per tab visible

#### Scenario: Hostname preselects the species

- **WHEN** a visitor arrives through `skills.finddatatech.cloud`
- **THEN** the redirect carries the skills species preselection and the gallery opens on it, while the bare canonical address opens unfiltered

#### Scenario: A material link still resolves

- **WHEN** a reader follows any material's self-contained page link from the gallery
- **THEN** that page is served at its unchanged address, independent of which view renders the link

### Requirement: Three domains open one inventory

The supply domain SHALL present one inventory through one canonical front door — `facet.finddatatech.cloud` —
and the remaining historical hostnames SHALL be compatibility doors over that same inventory, never a second
product face:

- `agent.finddatatech.cloud` — a compatibility door for everything already pointing at it. An HTML request
  SHALL redirect to the canonical front door. The machine surfaces (`/llms.txt`, `/llms-full.txt`,
  `/catalog.json`, `/robots.txt`) and per-material pages (`/materials/*`) SHALL be served with their own bytes
  and HTTP 200 from this host, without a redirect: those addresses are already published to AI crawlers and
  embedded material links, and a redirect would both add a hop to every crawl and turn a stable machine
  address into an unstable one.
- `skills.finddatatech.cloud` — redirect to the canonical front door with the skills species preselected, for a
  bounded compatibility window.
- `mcp.finddatatech.cloud` — the execution plane's host. Its protocol endpoints (`/<server>/mcp`), API, and
  health paths SHALL be served unchanged; its anonymous root SHALL redirect to the canonical front door. The
  registry console on this host is an operator surface, not a product entrance.

The canonical front door SHALL serve the entry view at its root. It SHALL NOT serve a second, standalone
human page at `/`: the shell owns the root, the entry view is one of its hash-addressed views, and every
other shell view SHALL remain reachable at its own hash address.

All hostnames SHALL be covered by the edge certificate (single SAN set; a re-sign that drops any prior domain
is a failure).

#### Scenario: The canonical front door serves the whole supply domain

- **WHEN** a visitor opens the canonical front door without a hash
- **THEN** the entry view renders inside the shell, and the shell's other views are reachable from it

#### Scenario: Every shell view stays reachable

- **WHEN** a signed-in user opens any of the shell's own views — the storefront, the creator console, the curation board, the studio, the docs, the fleet view — by address or by navigation
- **THEN** each renders; a root-path static page SHALL NOT shadow them

#### Scenario: An HTML request to a compatibility door redirects

- **WHEN** an anonymous client requests an HTML page on `agent.finddatatech.cloud`
- **THEN** it is redirected to the canonical front door

#### Scenario: A machine surface on a compatibility door does not redirect

- **WHEN** a client requests `/llms.txt`, `/llms-full.txt`, `/catalog.json` or `/robots.txt` on
  `agent.finddatatech.cloud`
- **THEN** the response is HTTP 200 carrying that surface's own bytes with a matching content type, with no
  redirect

#### Scenario: A material deep link survives on the compatibility door

- **WHEN** an already-published `/materials/<slug>` URL is requested on `agent.finddatatech.cloud`
- **THEN** the page is served with HTTP 200 and its content, with no redirect

#### Scenario: Skills door preselects the species

- **WHEN** a visitor opens `skills.finddatatech.cloud`
- **THEN** they are redirected to the canonical front door with the skills species preselected, and can clear
  the filter to see everything

#### Scenario: MCP anonymous root redirects, protocol endpoints never

- **WHEN** an anonymous client requests the root of `mcp.finddatatech.cloud`
- **THEN** it is redirected to the canonical front door, while a request to `/<server>/mcp` or `/api/*` on the
  same host is served by the registry unchanged

#### Scenario: Registry session keeps its console

- **WHEN** a client with a valid registry session requests the root of `mcp.finddatatech.cloud`
- **THEN** the registry console answers as its own spec requires — the redirect only governs anonymous traffic

#### Scenario: Certificate covers every door

- **WHEN** the edge certificate is re-signed for the supply domain's hostnames
- **THEN** its SAN list includes every prior domain plus the new ones, and a TLS handshake succeeds for all of
  them

#### Scenario: One brand across every door

- **WHEN** a client reads the brand string served from any of the four hostnames
- **THEN** it names the same product, and no host serves a second competing product brand
