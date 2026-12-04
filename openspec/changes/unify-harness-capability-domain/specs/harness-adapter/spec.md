# Spec Delta

## MODIFIED Requirements

### Requirement: Harness selection is declared per deployment and gated at deploy time

A deployment descriptor MAY declare its harness (`harness` field; absent = the runner's default
harness). A pack's serving contract SHALL be able to declare that harness as a bounded NAME
(the runner-side allowlist resolves a name, never a command), and the manifest validator SHALL
admit that declaration — a gate that reads a field the publish path refuses is a broken seam.
The declared name SHALL resolve to a canonical id in the harness catalog (openspec: harness-catalog),
and only ids carrying an `execute` facet SHALL be admissible as a serving harness. The runner SHALL
report the harnesses it can host in its heartbeat, and the deploy gate SHALL refuse — naming the
missing harness and the target runner — a deployment whose declared harness is not in the target
runner's reported set; unknown or absent self-report SHALL degrade open, exactly like the
model-roster gate. The heartbeat SHALL also carry the runner's pod co-hosting mode (density) so
fleet views can tell solo runners from pod runners; an absent density field SHALL degrade open
(read as a solo runner). Routing a deployment to a runner SHALL use the existing runner assignment
channel; no second placement mechanism SHALL be introduced.

#### Scenario: A harness-mismatched deployment is refused at deploy time

- **WHEN** a descriptor declares `harness: acp-claude-code` and the target runner reports only dsh
- **THEN** the deploy is refused with an error naming the harness and the runner

#### Scenario: A declared harness publishes and reaches the deploy gate

- **WHEN** a pack's serving contract declares `harness: acp-claude-code` and the pack is published
- **THEN** the manifest validates (the declaration resolves to a catalog id with an execute facet) and a deploy of the
  published version to a runner reporting only dsh is refused with the mismatch error

#### Scenario: A GUI-only editor id is not admissible as a serving harness

- **WHEN** a pack declares an install-only catalog id (no execute facet) as its serving harness
- **THEN** the manifest validator or the deploy gate refuses it, naming the missing execute capability

#### Scenario: The heartbeat reports hostable harnesses

- **WHEN** a runner with both dsh and ACP adapters heartbeats
- **THEN** its runner_stats row carries the harness set the deploy gate reads

#### Scenario: The heartbeat reports the runner's density mode

- **WHEN** a runner configured for pod co-hosting heartbeats
- **THEN** its runner_stats row carries a truthy pod density field, and a solo runner carries a
  falsy one

#### Scenario: Unknown harness metadata degrades open

- **WHEN** the target runner's heartbeat carries no harness field (older runner)
- **THEN** the deploy proceeds under the legacy behavior

### Requirement: Pack content materializes into the target harness's native layout

The runner's composition SHALL be harness-aware: a deployment's pack content — persona, skills,
MCP references, and data-workspace declaration — SHALL be materialized into the layout the
declared harness natively reads, as declared by that harness's `execute` facet in the harness
catalog (openspec: harness-catalog). For the default dsh harness this SHALL be the existing
private-home pipeline, unchanged; for an ACP harness this SHALL be a private per-agent
workspace carrying the persona as the harness's native project-instructions file, one
harness-native skill entry per pack skill, the MCP references on the harness's
session-creation channel as authorized streamable-http servers, and the data workspace
exposed through the process environment. Composition SHALL NOT materialize artifacts the
target harness cannot read (no dsh home for a non-dsh spawn). Pack parts with no honest
equivalent on the target harness SHALL fail closed with a structured error naming them
(deployment secrets) or degrade with a recorded warning (tool allowlists) — never silently
drop. Deployer billing SHALL be preserved across harnesses: a deployment pinning a billing
key reference authenticates its harness process with the deployer's key, uniform with the
dsh path's attribution semantics. A hosted harness name without a layout mapping SHALL serve
bare — workspace, environment, model — with the unmapped content parts named in a warning.

#### Scenario: An ACP deployment's pack content lands in the harness-native workspace

- **WHEN** an ACP-harness deployment with a persona, two skills, one MCP reference, and a
  data-workspace declaration is composed
- **THEN** its private workspace carries the persona as the harness's project-instructions
  file, one harness-native skill entry per skill, the MCP reference rides the
  session-creation channel as a streamable-http server bearing the caller's authorization,
  and the data workspace reaches the process as environment markers

#### Scenario: The dsh composition pipeline is unchanged

- **WHEN** a deployment on the default dsh harness is composed and spawned
- **THEN** it materializes exactly the private dsh home the runner produced before
  harness-aware composition — no harness-native workspace files appear in a dsh home, and
  no dsh home is built for a non-dsh spawn

#### Scenario: Deployment secrets are refused, not silently dropped

- **WHEN** an ACP-harness deployment declares deployment secrets and composition runs
- **THEN** composition fails with a structured error naming the secrets and the harness's
  lack of a controlled channel for them — the agent never starts half-credentialed, and the
  failure distinguishes itself from a fetch failure

#### Scenario: An unmapped harness serves bare with the gap named

- **WHEN** a hosted harness name has no layout mapping and its deployment declares pack
  content beyond the bare spawn inputs
- **THEN** the deployment still serves with its workspace, environment, and model, and a
  recorded warning names every content part that found no native mapping

#### Scenario: The deployer's billing key applies on the non-default harness

- **WHEN** an ACP-harness deployment pins a billing key reference while its runner holds a
  standing harness credential
- **THEN** the spawned harness process authenticates with the deployer's key, so its turns
  bill the deployer with the same attribution semantics as the dsh path

#### Scenario: Declared modules materialize where the catalog names

- **WHEN** an ACP-harness deployment declares a command and a rule, and the harness's catalog
  record names a commands location and a rules location
- **THEN** the command and rule are written to those locations in the harness's native form

#### Scenario: A module without a location degrades with a named warning

- **WHEN** a deployment declares a subagent but the harness's catalog record names no subagents
  location
- **THEN** composition still serves, and a recorded warning names the subagent module as having
  no location on that harness
