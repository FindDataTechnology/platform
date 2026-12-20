# document-search-index Specification

## Purpose
Local, deterministic search infrastructure for the document library: documents are chunked at ingest and indexed into an SQLite full-text index so library tools can answer lexical queries without any LLM or embedding dependency.

## Requirements

### Requirement: Documents are chunked and full-text indexed at ingest

When a document reaches `ready` status, the system SHALL split its extracted source text into chunks and record them in a full-text index keyed by document id. Chunking and indexing SHALL require no LLM calls and SHALL complete within the ingest request lifecycle for files up to the supported size cap. Deleting a document SHALL delete its chunks.

#### Scenario: upload completes with searchable chunks

- **WHEN** a supported file is uploaded and text extraction succeeds
- **THEN** the document reaches `ready` status with its chunks queryable in the full-text index in the same operation, with no intermediate `indexing` state

#### Scenario: deletion removes index entries

- **WHEN** a user deletes a document from the library
- **THEN** no chunk of that document SHALL remain in the full-text index, and subsequent searches SHALL not return it

### Requirement: Existing source text is backfilled on startup

On server startup, the system SHALL ensure every `ready` document with source text has chunks in the full-text index. The backfill SHALL be idempotent (re-running produces no duplicate chunks) and SHALL skip documents already indexed. A backfill failure for one document SHALL not block others.

#### Scenario: first boot after upgrade

- **WHEN** the server starts with pre-existing `ready` documents that have source text but no chunks
- **THEN** their chunks are built and searchable without user action, and a second startup performs no duplicate work

### Requirement: Lexical search returns ranked chunk hits

A search over the library SHALL return matching chunks ranked by full-text relevance, each carrying the document id, document name, and a character offset or locator into the document's source text. Searches SHALL filter optionally by collection or document. An empty or no-match query SHALL return an empty result list, not an error.

#### Scenario: search hits across documents

- **WHEN** a query term appears in two library documents
- **THEN** the search returns ranked chunk hits from both documents with names and locators sufficient to read the surrounding text

#### Scenario: no matches

- **WHEN** a query matches no chunk
- **THEN** the search returns an empty list with a success status

### Requirement: Search admits knowledge concepts

A library search SHALL return knowledge concept hits alongside document chunk hits. Each concept hit SHALL carry its concept id, title, `type`, `status`, computed trust tier, and a body snippet, and SHALL identify itself as a concept hit so callers can fetch the full page.

#### Scenario: Concept appears in search results

- **WHEN** a query matches a concept's title or body
- **THEN** the result set includes a concept hit with id, title, type, status, and trust metadata

#### Scenario: Document hits are unchanged

- **WHEN** a query matches only ingested document chunks
- **THEN** document hits keep their existing shape and ranking

### Requirement: Structural expansion over links

The system SHALL expand a concept hit by one link hop, including its linked concepts and backlinks, bounded by a documented limit, so a retrieved page carries its immediate context.

#### Scenario: Linked context is included

- **WHEN** a matched concept links to another concept
- **THEN** the linked concept is available as expanded context and is marked as an expansion rather than a direct match

#### Scenario: Expansion is bounded

- **WHEN** a matched concept has more links than the documented limit
- **THEN** expansion stops at the limit and does not degrade the direct matches

### Requirement: Trust and lifecycle priors

Search ranking SHALL apply lifecycle and trust priors: `deprecated` concepts MUST NOT be presented as current, `stale_after` passed concepts SHALL be down-ranked, and among otherwise comparable hits a higher trust tier SHALL rank above a lower one. The priors MUST NOT remove a hit that the caller explicitly filtered for.

#### Scenario: Human-reviewed outranks unverified

- **WHEN** two concepts match a query comparably and one is `human-reviewed` while the other is `unverified`
- **THEN** the human-reviewed concept ranks higher

#### Scenario: Deprecated resolves to replacement

- **WHEN** the only match is deprecated and carries `superseded_by`
- **THEN** the result identifies the replacement concept for the caller

#### Scenario: Stale is down-ranked not dropped

- **WHEN** a concept's `stale_after` has passed and it otherwise matches
- **THEN** it is returned with a stale flag and a lower rank

### Requirement: Search degrades without an embedding provider

Structure-aware search SHALL remain functional when no embedding provider is configured, using lexical and structural signals only, and SHALL report the effective retrieval rung rather than a configured one.

#### Scenario: No provider configured

- **WHEN** the platform runs without an embedding provider
- **THEN** search returns lexical plus structural results and reports a non-vector rung
