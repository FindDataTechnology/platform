## REMOVED Requirements

### Requirement: Tree skills are never served as a degraded single document

**Reason**: The refusal made every pack whose skill ships auxiliary files undeployable (registry registration validates this URL anonymously and got HTTP 400; 20+ Anthropic-derived packs carry `LICENSE.txt`). The concern it encoded (a silently degraded, files-dropped twin) is answered by announcing the file count instead of refusing.

**Migration**: Callers that treated this route as "400 means tree skill" switch to reading `X-Skill-Auxiliary-Files`; the body is now always served, and per-file reads still expose the files.

## ADDED Requirements

### Requirement: Tree skills are served as an announced single document

The facet's public single-document skill endpoint (the anonymous per-skill raw markdown route that registry skill registration validates against) SHALL serve the skill's synthesized SKILL.md body for every pack skill, whether or not its entry carries auxiliary files. For a skill that carries auxiliary files the response SHALL announce their count in the `X-Skill-Auxiliary-Files` header (`0` or absent for a files-free skill), so no caller can mistake a tree skill's document for the whole skill. Per-file reads under the detail view's visibility rules remain the inspection path for auxiliary files. No marketplace read surface SHALL drop body content it could serve.

#### Scenario: Raw-md endpoint serves a tree skill's body with the files announced

- **WHEN** an anonymous caller fetches the raw markdown route of a skill whose entry carries auxiliary files
- **THEN** the endpoint returns the synthesized SKILL.md body with `X-Skill-Auxiliary-Files` set to the file count

#### Scenario: Single-file skill keeps serving raw markdown

- **WHEN** an anonymous caller fetches the raw markdown route of a skill without auxiliary files
- **THEN** the endpoint serves the body with synthesized frontmatter exactly as before

#### Scenario: Registry registration validates a tree skill's document

- **WHEN** pack deploy registers a skill that carries auxiliary files with its single-document `skill_md_url`
- **THEN** the registry's anonymous fetch succeeds and the skill is registered with its body
