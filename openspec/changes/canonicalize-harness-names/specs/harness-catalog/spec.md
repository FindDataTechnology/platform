# harness-catalog — name canonicalization

## MODIFIED Requirements

### Requirement: Harness name comparison

All harness name comparisons (deploy gate, materializer, registry) SHALL
normalize both sides through `canonicalHarnessId()` before comparing.

#### Scenario: catalog id matches alias

Given a pack declares `serving.harness: "claude-code"`
And the runner reports hosted: `["acp-claude-code"]`
When the deploy gate compares them
Then the harness SHALL be accepted (catalog id resolves to same canonical)

#### Scenario: unknown name falls back

Given both names are unknown to the catalog
And `sameHarness("foo", "foo")` is called
Then the result SHALL be `{ same: true, normalized: false }`