# facet-platform delta

## ADDED Requirements

### Requirement: published knowledge artifacts are anonymously readable

When KNOWLEDGE_PUBLIC_DIR is set, a published artifact SHALL be readable anonymously at /public/artifacts/<id> with byte-identical content, unpublished ids SHALL answer 404, and /public/health SHALL report enabled:true.

#### Scenario: published artifact anonymous read
- **WHEN** an artifact is published and fetched anonymously
- **THEN** the bytes match the upload (sha256) and public/health reports enabled:true with published ≥ 1

#### Scenario: unpublished id
- **WHEN** an unpublished artifact id is fetched anonymously
- **THEN** the response is 404, never a 200 with an empty body
