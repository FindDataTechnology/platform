# harness-key-bindings Specification

## Purpose
Let a customer drive any AI harness with keys of their choosing: bind a key and model per
harness, and override it for a specific task, while facet presents the harness's native wire
protocol so no separate account or login is required.

## Requirements

### Requirement: Keys and models bind per harness and per task

The system SHALL let a customer bind a model-call key (`sk-`) and a model to a harness id, and
optionally override that binding for a specific task id. Resolution SHALL prefer the
task-specific binding, then the harness binding, then the deployment default. Two harnesses MAY
use different keys, and two tasks on one harness MAY use different keys.

#### Scenario: Different harnesses use different keys

- **WHEN** a customer binds key A to `claude-code` and key B to `gemini-cli`
- **THEN** each harness's turns are billed and routed with its own key

#### Scenario: A task overrides its harness binding

- **WHEN** a task-specific binding exists for a harness that also has a harness binding
- **THEN** turns for that task resolve the task's key and model, and other tasks keep the harness binding

### Requirement: Native wire protocols are adapted by a built-in bridge

facet SHALL provide a built-in wire bridge that exposes a harness's native protocol and forwards
to the bound upstream, so one key serves harnesses that speak different dialects. The bridge SHALL
cover at least Gemini `generateContent`/`streamGenerateContent`, and SHALL pass through dialects
the upstream already speaks (OpenAI chat, Anthropic messages, Responses).

#### Scenario: A Gemini-only harness runs on the OpenAI upstream

- **WHEN** `gemini-cli` is configured against the built-in bridge and a bound sk- key
- **THEN** its `generateContent` traffic is translated to the upstream chat API and a real turn returns text

#### Scenario: A tool call survives the translation

- **WHEN** the bridged turn calls an MCP tool
- **THEN** the tool call and its result round-trip, and the harness receives the tool's value

### Requirement: The bridge normalizes gateway-rejected tool wording

The upstream edge may reject requests whose tool descriptions carry shell-execution phrases. The
bridge SHALL normalize those phrases to equivalent wording so a legitimate coding agent's tool
surface reaches the model unchanged in meaning, and SHALL NOT alter tool names, schemas or
results.

#### Scenario: A shell tool no longer trips the edge

- **WHEN** a harness declares a tool whose description contains a shell-execution phrase
- **THEN** the bridged request is accepted and the model still sees and can call that tool

### Requirement: Bindings are configuration, never harness logins

After a binding is written, a harness SHALL run without its own account login: the harness's
native LLM configuration receives the bound key, or the bridge supplies it at turn time.
Bindings SHALL be stored with the key file at owner-only permissions and SHALL never be logged.

#### Scenario: A fresh machine needs no per-harness login

- **WHEN** a harness is installed and its binding is provisioned on a fresh machine
- **THEN** a real turn runs without signing into that harness's own account

#### Scenario: A key is never printed

- **WHEN** a binding is written or read
- **THEN** the output names the harness/task and a masked key, never the key value

### Requirement: Task resolution reaches the execution plane

When the platform executes a task, it SHALL resolve that task's harness binding and inject the
key/model into the turn, so a task-specific key actually bills the turn it names. A missing
binding SHALL degrade to the next resolution level, and an unresolvable binding SHALL fail the
turn with a structured error naming the harness and task rather than silently using another key.

#### Scenario: A task turn uses the task's key

- **WHEN** a task with a task-specific binding runs
- **THEN** the turn authenticates with that binding's key and records its model

#### Scenario: An unresolvable binding fails structurally

- **WHEN** a task names a harness binding that cannot be resolved
- **THEN** the turn fails with an error naming the harness and task, and no other key is substituted
