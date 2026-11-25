# Spec Delta — agent-document

## MODIFIED Requirements

### Requirement: Four emit targets produce defined artifacts from one document

The system SHALL support four targets from a single Agent Document: **personal preset**
(cell-local, no publish gate), **pack draft** (enters the market publish gate),
**fleet template** (enters template instantiation/deploy), and the **blueprint pipeline**
(validate → approve → cast → trial → signoff → iterate). The Agent Document's persistent
form SHALL be the owner's blueprint draft record, carrying an explicit kind
(`agent` | `team`): the composition editor always works on a persisted, autosaved draft,
and the blueprint pipeline advances **that same record** rather than a copy. Each emit
target SHALL re-validate at emit time and SHALL produce an artifact of its own declared
lifecycle; the document itself SHALL NOT be mutated by an emit. Autosaving the draft SHALL
NOT create any market, cast, or cluster artifact.

Because creation and run are separate domains, each emit target SHALL name the host that
owns it, and a surface SHALL NOT offer an emit action whose host does not serve it:

- **personal preset** and **pack draft** are cell-local and SHALL be offered only on a host
  that carries the caller's cell (the run domain);
- **pack publish via the blueprint pipeline** SHALL be offered on the supply domain —
  a `team` document through approve → cast → trial → signoff, and an `agent` document
  through approve → cast (it has no trial chain; see the sibling requirement);
- a cast artifact SHALL be a market entry in its own right, carrying
  `category: "agent"` for an agent document and `category: "fleet"` for a team document.

#### Scenario: Emit to a cell-local preset

- **WHEN** a document is emitted as a personal preset on the run domain
- **THEN** the preset is stored cell-locally with no publish gate and is not visible to other users

#### Scenario: Emit to a pack draft

- **WHEN** a document is emitted as a pack draft on the run domain
- **THEN** it enters the existing publish gate and, on publish, becomes a versioned market entry subject to the marketplace's immutability rules

#### Scenario: Emit to a blueprint

- **WHEN** a document's pipeline advances (approve / cast / trial / signoff / reseal)
- **THEN** the gates operate on the same persisted draft record — no second copy is created — the record SHALL NOT be castable before approval, and the trial stage runs only against a cast artifact (先有包才能装台)

#### Scenario: Autosave persists, not emits

- **WHEN** edits autosave the working document
- **THEN** only the owner's draft record changes; no market entry, cast manifest, or cluster appears

#### Scenario: A surface offers only the emits its host serves

- **WHEN** the supply-domain Studio renders a document
- **THEN** it offers approve → cast → publish, and it SHALL NOT render a cell-local preset or draft emit action that the supply host cannot serve

#### Scenario: Agent document casts to a market entry

- **WHEN** an approved `agent` document is cast on the supply domain
- **THEN** a market pack version is published with `category: "agent"` and the document's three buckets, and the document record itself is unchanged apart from its cast pointer

### Requirement: Editor convergence SHALL NOT converge lifecycles

The platform MAY provide a single composition editor for all four emit targets, but the
four lifecycles SHALL remain distinct: the blueprint approve → cast → iterate pipeline,
pack version immutability, cell-local preset residency, and template instantiation SHALL
each retain their existing rules. Merging the editing surface SHALL NOT merge, weaken, or
bypass any lifecycle gate.

The two document kinds SHALL likewise keep their own pipeline shapes: a `team` document
has the full approve → cast → trial → signoff → reseal chain; an `agent` document has
approve → cast only. Offering a `team`-only stage on an `agent` document, or refusing the
`agent` cast lane, SHALL both be defects — the kind bounds the chain, it does not abolish it.

#### Scenario: One editor, four lifecycles

- **WHEN** a single composition editor is used to produce a preset, a pack, a template, and a blueprint
- **THEN** each artifact still obeys its own lifecycle — e.g. a blueprint still requires approval before cast, and a published pack version remains immutable

#### Scenario: Agent documents have no trial stage

- **WHEN** an `agent` document is approved and cast
- **THEN** trial and trial-signoff are refused with the kind named, while approve and cast succeed
