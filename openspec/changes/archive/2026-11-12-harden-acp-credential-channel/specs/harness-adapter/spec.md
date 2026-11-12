## ADDED Requirements

### Requirement: Harness credentials never persist in a harness config directory

An ACP harness's credentials SHALL reach the child process only through the spawn environment the runner injects
(`AGENT_RUNNER_ACP_ENV`, plus a deployment's own credential override) — the channel the harness actually reads, per
add-harness-adapter D9. Whenever the spawn names a harness config directory (`CLAUDE_CONFIG_DIR`) that directory SHALL NOT
retain credential values: at every spawn the runner SHALL inspect its `settings.json` and, when it carries a credential
value — `env.ANTHROPIC_AUTH_TOKEN`, `env.ANTHROPIC_API_KEY`, or a top-level `apiKey` / `primaryApiKey` — SHALL rewrite the
file without those keys at mode 0600, logging the dropped key names and never their values. The guard SHALL act only on a
directory the spawn names explicitly, and MUST NOT fall back to the CLI's default `$HOME/.claude`, because that is also where
an operator's own harness configuration lives in exactly that shape. A file that cannot be parsed, read, or rewritten SHALL
be left as found and reported by path; the runner MUST NOT treat an unsanitized file as sanitized, and MUST NOT fail or
refuse the spawn because of this guard — a dirty config file is a disclosure to log, not a reason to take the agent down.

#### Scenario: A settings file carrying the live token is stripped at spawn

- **WHEN** the runner spawns an ACP child whose named config directory's `settings.json` carries `env.ANTHROPIC_AUTH_TOKEN`
- **THEN** the file is rewritten without that key at mode 0600, the log line names the dropped key only (never the value),
  and the child still authenticates from the injected environment

#### Scenario: A clean config directory is left untouched

- **WHEN** the named config directory has no `settings.json`, or one whose settings carry no credential value
- **THEN** nothing is written by the guard, and the spawn proceeds unchanged

#### Scenario: Only the directory the spawn names is guarded

- **WHEN** the spawn sets no `CLAUDE_CONFIG_DIR`, and a `$HOME/.claude/settings.json` carries a credential value
- **THEN** that file is neither rewritten nor re-moded, and nothing is logged — the runner does not reach into a home
  directory it was not pointed at

#### Scenario: An unparseable file degrades open and is named

- **WHEN** the named config directory's `settings.json` is not valid JSON, or cannot be read or rewritten
- **THEN** the file is left as found, the runner reports it by path, and the spawn still proceeds
