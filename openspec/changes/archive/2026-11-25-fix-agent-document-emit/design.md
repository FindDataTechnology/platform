# Design

## Context

See proposal.md — Why. Three constraints from the current code shape the approach:

1. **`buildCastManifest` already handles `kind: "agent"`.** `assembleManifest`
   branches on kind: an agent document takes `content.name` / `content.description`
   and `category: "agent"`, skips `fleet`. Verified by running it: the produced
   manifest is `{name, description, category:"agent", agents, mcpServers, skills, _casting}`
   and `collectPublishVerdict(manifest)` returns **zero items** — the full publish
   gate passes with no changes.
2. **`classifyCastAdmission` is kind-agnostic.** It reads `status` / `approvedBy` /
   `trialReport` / `castPackId`; an agent document simply never has a trial report,
   which only matters for the reseal branch. `status: "approved"` → allowed.
3. **The sellability gate never fires on an agent document.** `isTemplateManifest`
   requires `manifest.fleet`; agent documents have no fleet, so the priced-publish
   trial-report gate is structurally inapplicable. This is existing behaviour, not
   something this change introduces.

So the server-side change is small on purpose: remove two kind guards, leave the
machinery alone.

## Goals / Non-Goals

**Goals:**
- One agent document, on the supply domain, can go 新建 → 校验 → 批准 → 铸造 → 发布
  市场 without touching the run domain.
- The ribbon tells the truth for both kinds without either kind borrowing the
  other's stages.
- The Studio stops rendering cell-local emit actions it cannot serve.

**Non-Goals:**
- No new store, no migration. `studio-docs.db` schema unchanged.
- No agent trial lane. An agent document has no fleet; there is nothing to fire.
- No change to `/api/agent/presets` or `/api/pack-drafts` on either host — they
  stay cell-local, and the run domain keeps them.
- Management-IA consolidation and the unified create entry are separate changes.

## Decisions

### D1 — Agent documents get approve → cast; trial/signoff stay refused

`server/routes/blueprints.js` has four `kind === "agent"` guards: approve, cast,
trial, trial-signoff. Remove the first two; keep the last two, with wording that
names the kind ("agent documents have no trial lane — there is no fleet to run").

*Alternative considered:* keep all four and give the agent document a separate
"publish" route. Rejected: that is a second path to the market, and
`agent-document` already says all emit targets validate through the same
validator and produce artifacts of their own lifecycle. Cast **is** the publish
path; one path, two kinds.

*Alternative considered:* treat a single-agent document as a one-member team so it
inherits the whole chain. Rejected: it would require a `fleet` block the author
never wrote, and would make the market entry `category: "fleet"` — the wrong
shape for a single role, and it would then trip the priced-template sellability
gate for no reason.

### D2 — Ribbon is one projection with a kind-shaped stage set

`teamRibbon` in `web/src/lib/workspace-lifecycle.ts` stays the single projection
function; add an exported `agentRibbon(doc, ctx)` beside it (or a `kind` parameter
on `teamRibbon` — see the note below). Both are pure functions over the same
server state, so the existing `scripts/test-workspace-lifecycle.mjs` extends
rather than forks.

The agent stage set is `["draft", "approve", "cast"]`:
- draft → next action `approve`, enabled iff validation is green (server re-checks);
- approved → next action `cast`, approver-only (server enforces 403);
- cast → no next action; render the cast version and the trial hand-off.

Prefer a `kind` param over a second function: the two branches already share
`stage()` / `isApprover` / the notice-key machinery, and a single entry point
means a future stage cannot be added to one kind silently. `RibbonStageKey` gains
no new value — i.e. `trial`/`sign`/`reseal` simply never appear in an agent view.

*Alternative considered:* a separate ribbon component for agent documents.
Rejected: `LifecycleRibbon` is presentation over `RibbonView`; two components
would let the two drift in styling and testids, the exact failure the single
`ws-ribbon` testid was created to prevent.

### D3 — The Studio's two cell-local emit buttons are removed, not redirected

`emitPreset` and `emitDraft` call cell endpoints. On the supply host there is no
cell, so they cannot be repaired — only removed from this surface.

Replace the `ws-emit` block on the supply host with the cast-stage affordances:
- before cast: nothing extra (the ribbon's approve/cast is the action);
- after cast: 「装进工作台试用」 (reuses `supply-studio`'s existing trial requirement
  and the `trialHandoffHref` / `deployCastPack=` deep link the cast-to-deploy
  loop already uses) and 「查看市场详情」.

On the **run** host the two emit actions remain meaningful — but `AgentStudioPage`
no longer renders on the run host at all (`/studio` is a cross-domain redirect
since W2). So the honest move is to delete the emit block, not to make it
host-conditional: there is exactly one host, and it cannot serve them. If a run
host ever mounts the workspace again, the host-supplied `onNavigate` /
`onDeployTeam` props are the existing seam for that; the emit block can come back
behind a host capability flag at that time.

*Alternative considered:* probe `/api/mypacks` at mount and hide the buttons on
501. Rejected: a runtime probe to decide static host capability makes the surface
flicker and still ships dead code to the host that cannot use it.

### D4 — Cast provenance rides `_casting` unchanged

`buildCastManifest` stamps `_casting: {source, blueprintId, version, approvedBy,
approvedAt, diffSummary}` on every cast, agent documents included. No consumer
requires a fleet: `blueprint-cast-state`'s same-name reclaim reads
`_casting.blueprintId`; `fleets.js` reads it for the source chip but only on
fleet pages. So an agent pack carries honest provenance and nothing breaks.

The `trialReport` sub-key is simply absent for agent documents (no trial ran);
`pack-sellability-gate` only reads it for fleet manifests, so a priced agent pack
is not blocked — that is the existing pre-change behaviour and is recorded as a
risk, not silently changed here.

## Risks / Trade-offs

- **A priced agent pack needs no trial report.** → Pre-existing: the sellability
  gate keys on `manifest.fleet`. This change does not widen it (agent packs could
  not be cast before, so no priced agent pack exists yet). If pricing single-role
  agents becomes a product goal, extend the gate to key on `category` — a
  separate change with its own spec.
- **`kind` is fixed at creation** (`blueprints.js` 400s a kind flip). → An author
  who built an agent document and then wants a team must create a new document.
  Unchanged by this change; noted so the ribbon's "agent has no trial" does not
  read as a bug.
- **Same-name cast collisions.** Casting an agent document the author already
  published re-publishes onto the same pack (the existing stale-pointer /
  same-name-reclaim chain), producing a new version of `category: "agent"` — the
  intended update path. No new code; covered by the existing cast-state tests.
- **The market must render `category: "agent"` sanely.** → One such pack already
  exists (`G5fv20BuxoXfvo91jPqNRg`); the market detail renders it today. Add an
  e2e pin so a future market change cannot drop the category.

## Migration Plan

No data migration. Rollout is a normal image bump of platform+facet (same image,
two roles):
1. Land the server guard removal + ribbon projection + emit-block removal together
   (one release — a ribbon that offers cast over a server that 409s would be a
   false affordance, and vice versa).
2. Verify: create an agent document on the supply domain with a supply-only
   identity, validate green, approve, cast, confirm the market shows a
   `category: "agent"` version; confirm trial/signoff still 409.
3. Rollback: revert the image tag. Agent documents already cast remain valid
   market entries (immutable versions); no cleanup needed.

## Open Questions

- Whether the two emit actions should return behind a host capability flag if a
  run-domain workspace host is reinstated. Deferred — no such host exists, and the
  `onNavigate`/`onDeployTeam` prop seam covers the eventual need.
