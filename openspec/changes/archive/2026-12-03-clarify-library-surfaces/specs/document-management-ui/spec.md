## MODIFIED Requirements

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
