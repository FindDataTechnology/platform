# Spec Delta

## MODIFIED Requirements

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

### Requirement: Client walkthroughs are verified against real environments

Every harness in the harness catalog SHALL carry a walkthrough record in its deep guide, verified against a real environment: a real console-minted caller key through `connect`, a real `install --write-mcp` landing skills in the target's directory and the native MCP config in the target's shape (byte-verified), and a real end-to-end round in which the harness calls a facet MCP tool and the returned value matches an independent direct read (双读数). Where a harness has no headless entry, the walkthrough SHALL run the real client through a logged-in browser session rather than downgrading to a config-only claim. Guides SHALL state the honest boundaries discovered by the walkthrough — a pack's MCP references reflect its manifest, connectivity further requires the server healthy and visible to the key's groups, and probes must carry both Accept types.

#### Scenario: A reader trusts the guide's path

- **WHEN** a reader follows a client guide's install and connect steps
- **THEN** the documented skill paths and MCP config shapes match what the CLI actually writes, and the guide records a real turn reading data back

#### Scenario: Boundaries are stated, not hidden

- **WHEN** a pack's MCP reference points at a server that is disabled or invisible to the caller's groups
- **THEN** the guide explains the resulting 405/401 honestly instead of implying misconfiguration of the client
