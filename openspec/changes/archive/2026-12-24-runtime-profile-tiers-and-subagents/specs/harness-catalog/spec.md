# Spec Delta

## MODIFIED Requirements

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
