# document-management-ui Specification

## Purpose
Defines the React-based Documents page UI for managing document uploads, viewing status, and querying indexed documents.

## Requirements

### Requirement: Users can view the Documents panel at /documents route

The web application SHALL expose a `/knowledge` route (with `/documents` redirecting to it) that renders the React library page, accessible from the sidebar navigation. The page SHALL be organised as two sibling tabs — 文档 (Documents) and 知识页 (Knowledge pages) — rendered by the shared `Tabs` primitive (role=tablist/tab, aria-selected, arrow/Home/End keyboard contract). The default selected tab SHALL be 文档. The page header subtitle SHALL carry both a one-line positioning sentence and the document count.

The 文档 tab SHALL show the document list with status, upload affordances, content preview, delete, and collections grouping, each file and each collection carrying a "Start conversation" action. The 知识页 tab SHALL show the OKF concept workspace (concept list by space, reader/editor, backlinks, trust badges, human review, lifecycle/freshness controls, health report). Neither tab SHALL present a question/answer interface; conversation happens in the chat window.

#### Scenario: Navigate to Documents panel

- **WHEN** user clicks the knowledge nav item
- **THEN** the application SHALL navigate to the `/knowledge` route (`/documents` redirects there)
- **AND** SHALL render the library page with the 文档 tab selected by default

#### Scenario: Documents and knowledge pages are separate tabs

- **WHEN** the library page renders
- **THEN** a tablist presents 文档 and 知识页 as sibling tabs, and only the selected tab's panel is shown
- **AND** switching tabs follows the shared keyboard contract (arrow keys move the tab and the view; Home/End jump to first/last)

#### Scenario: Page loads document list

- **WHEN** user selects the 文档 tab
- **THEN** the page SHALL fetch current document list via `/api/documents` endpoint
- **AND** SHALL display each document with id, name, type, status, and addedAt

#### Scenario: Knowledge page workspace lives under its own tab

- **WHEN** user selects the 知识页 tab
- **THEN** the OKF concept list, reader/editor, backlinks, trust, review and health controls are shown within that tab's panel, not stacked above the document list

#### Scenario: Start conversation actions are present

- **WHEN** the 文档 tab renders
- **THEN** each document row and each collection card exposes a "Start conversation" action that hands off to the chat composer, and no query input exists on the page

#### Scenario: Header positions the surface and keeps the count

- **WHEN** the library page renders
- **THEN** the header subtitle shows a positioning sentence describing what the surface is for, together with the document count (not the count alone)

#### Scenario: Existing test contracts survive the tab split

- **WHEN** the e2e suite runs against the library page
- **THEN** the document-row, converse, and collection test ids remain present and addressable after the tab split (a test id MAY move onto a tab element but MUST NOT be renamed or removed)

### Requirement: Users can upload documents via drag-drop or file picker

The library page SHALL accept uploads via (a) clicking the upload button/file picker, and (b) drag-and-drop files onto the chat input in any page. Files SHALL be auto-detected by extension and validated against supported types. Uploads resolve to terminal status in the upload flow (`ready` or `error` with a message); a non-terminal status lasting longer than a documented bound SHALL surface a visible warning.

#### Scenario: Drag-drop a PDF to chat input

- **WHEN** user drags a PDF file onto the Composer textarea
- **THEN** the system SHALL submit it to `/api/documents` endpoint
- **AND** SHALL show the attachment chip resolving to attached or failed based on the terminal response

#### Scenario: File picker upload

- **WHEN** user clicks upload button and selects multiple files
- **THEN** the system SHALL submit each file sequentially
- **AND** each SHALL appear in the list with its terminal status (`ready` or `error`), with no unbounded `indexing` state

### Requirement: Document status is tracked via WebSocket events

Document status transitions (`queued` → `ready` or `error`) SHALL be broadcast as `documents_status` WebSocket events where an async boundary still applies. The UI SHALL reflect status without polling; with synchronous ingest, the upload response itself carries the terminal status and events are a consistency mechanism.

#### Scenario: Status updates live in UI

- **WHEN** a document finishes ingestion
- **THEN** server SHALL emit a `documents_status` event with the terminal status
- **AND** the UI SHALL update that row's status badge accordingly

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
