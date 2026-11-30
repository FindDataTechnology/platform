# Spec Delta

## ADDED Requirements

### Requirement: The knowledge route serves the wiki workspace

The `/knowledge` route SHALL render the wiki workspace (concept list by space, concept view/editor, backlinks, trust badges, and health) in addition to the existing document upload, document list, status, and collection affordances. Deep links to a concept SHALL be addressable so a concept can be opened directly.

#### Scenario: Open a concept by deep link

- **WHEN** the user navigates to a concept's workspace URL
- **THEN** the workspace opens that concept for reading

#### Scenario: Document affordances remain

- **WHEN** the user opens the knowledge workspace
- **THEN** uploads, the document list with status, and collections are still present and functional

### Requirement: Trust and lifecycle are visible in the UI

The workspace SHALL display each concept's computed trust tier, lifecycle status, staleness, generation actor, and latest verification, and SHALL offer human review actions only when a human identity is present. The UI MUST NOT offer a control that writes a trust tier directly.

#### Scenario: Badge reflects computed tier

- **WHEN** the user opens a concept whose latest content is agent-generated with no current human verification
- **THEN** the header shows a non-human-reviewed trust badge and an available review action

#### Scenario: No direct tier editing

- **WHEN** the user inspects concept metadata
- **THEN** no control lets them set the trust tier by hand

### Requirement: The page keeps conversation out of the library

The knowledge workspace SHALL NOT present a question/answer interface; conversation remains the chat window's job. Handoffs to chat SHALL continue to work for both documents and concepts.

#### Scenario: No Q&A box

- **WHEN** the knowledge workspace renders
- **THEN** there is no query or answer input, and the existing start-conversation handoffs remain available

#### Scenario: Concept handoff

- **WHEN** the user starts a conversation from a concept
- **THEN** the chat opens with that concept referenced for retrieval
