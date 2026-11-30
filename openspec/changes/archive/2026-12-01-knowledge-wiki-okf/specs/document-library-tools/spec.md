# Spec Delta

## MODIFIED Requirements

### Requirement: The library is exposed to the agent as MCP tools

The platform SHALL expose an in-process MCP server, registered through the existing MCP configuration channel, providing the four library tools `list_library`, `search_library`, `read_document`, and `fetch_document_file`, plus the knowledge tools `read_page`, `write_page`, `verify_page`, and `link_pages`. Tool names SHALL follow the platform's existing MCP naming convention (`mcp__<server>__<tool>`). The tools SHALL be mounted not only in interactive chat lanes but also in agent-team execution turns and in 智语 rooms' deployed members, via the execution-side convergence point for lane tool supply (one mount, not per-path writers); mounting into a deployment member's cell SHALL pass the existing dsh tool-supply whitelist gate. If the MCP server fails to start, the lane runtime SHALL still start and the failure SHALL be logged.

#### Scenario: tools appear in the agent session

- **WHEN** a chat session starts with the library MCP server configured
- **THEN** the agent's tool roster includes the library tools and can invoke them mid-conversation

#### Scenario: library unavailable does not break chat

- **WHEN** the library MCP server fails to initialize
- **THEN** the chat session starts and functions without library tools, and the failure is recorded in server logs

#### Scenario: fleet turn carries the library tools

- **WHEN** an agent-team execution turn starts for a member whose cell has the library server whitelisted
- **THEN** the member's tool roster includes the library tools

#### Scenario: summoned room member carries the library tools

- **WHEN** a fleet is summoned into a 智语 room via the existing one-click bring-team flow
- **THEN** the deployed members can invoke library tools inside room turns, subject to the retrieval boundary

## ADDED Requirements

### Requirement: search results carry knowledge trust metadata

`search_library` SHALL return knowledge concept hits with concept id, title, `type`, `status`, computed trust tier, and a snippet, and SHALL mark concepts as expansions when they were reached by link rather than direct match.

#### Scenario: agent sees trust context

- **WHEN** the agent calls `search_library` and a concept matches
- **THEN** the hit carries the concept id and its computed trust tier so the agent can cite it accurately

### Requirement: read_page returns a whole concept

`read_page` SHALL accept a concept id and return its frontmatter, computed trust metadata, backlinks, and full Markdown body. Reading a missing concept SHALL return a tool error the agent can act on.

#### Scenario: read a concept

- **WHEN** the agent calls `read_page` with an existing concept id
- **THEN** the concept's body and metadata are returned in one result

#### Scenario: missing concept

- **WHEN** the agent calls `read_page` with an id that does not exist
- **THEN** the tool returns an error result stating the concept does not exist

### Requirement: write_page creates agent drafts

`write_page` SHALL create or update a concept with `generated.by` naming the writing actor and `status: draft` when the page is new. An agent SHALL NOT be able to write a `verified` event with a `human:` actor, and SHALL NOT be able to set the computed trust tier.

#### Scenario: agent writes a draft

- **WHEN** the agent calls `write_page` for a new concept
- **THEN** the file is written with `generated.by` set to the agent actor and `status: draft`

#### Scenario: agent cannot self-certify as human

- **WHEN** the agent supplies a `verified` event with a `human:` actor through `write_page`
- **THEN** the write is refused with a specific error

### Requirement: verify_page records a human confirmation

`verify_page` SHALL append a `verified` event only when the caller presents a verified human identity, using `human:<id>`. The tool SHALL refuse an agent or process identity and SHALL not create a review record for it.

#### Scenario: human confirmation

- **WHEN** an authenticated human calls `verify_page` on a concept
- **THEN** a `verified` event with `human:<their id>` is appended and the tier becomes `human-reviewed` if current

#### Scenario: non-human verification is refused

- **WHEN** a caller without a human identity calls `verify_page`
- **THEN** the tool returns an error and no verification event is written

### Requirement: link_pages maintains concept links

`link_pages` SHALL add or remove a link from one concept's body to another concept id and SHALL keep the derived backlink index consistent. Linking to a non-existent concept SHALL be allowed and reported as unresolved.

#### Scenario: add and remove a link

- **WHEN** the agent links concept A to concept B and later removes it
- **THEN** B's backlinks include A after the first call and exclude A after the second

### Requirement: Knowledge tools respect the turn's project boundary

`read_page`, `write_page`, `verify_page`, `link_pages`, and knowledge hits from `search_library` SHALL be bounded by the same turn project attribution as the library tools: concepts outside the boundary MUST answer as non-existent rather than forbidden.

#### Scenario: out-of-boundary concept is invisible

- **WHEN** an agent in a project-scoped turn asks for a concept outside its boundary
- **THEN** the tool answers that the concept does not exist and reveals no metadata about it
