# The runner owns the ACP harness config directory it names

## Why

2026-11-13, the ACP lane on `agent-runner-c` was found **dead since the day it was first exercised**: every turn
returned `503 No available accounts` after eleven retries. The cause was one missing file.

`claude-code-acp` (harness SDK 0.2.44) picks its model from `<CLAUDE_CONFIG_DIR>/settings.json`'s top-level `model`.
Neither the spawn env's `ANTHROPIC_MODEL` nor the ACP `session/new` `_meta.claudeCode.options.model` the adapter
sends changes that — both were in place on the failing runner and it still asked for the harness's built-in default
(`claude-sonnet-4-5`). The gateway routes by model, the `dev-sandbox` group has no upstream for that model, so the
request never had an account to land on: a 503 that looks like an outage and is actually a missing declaration.

Worse, **no code writes that file**. We already recorded this on 2026-11-12 while hardening the credential channel:
`/data/.claude-acp/settings.json` on `agent-runner-serving` had been written by hand on 2026-10-14 and never touched
since — drift. The credential guard added then *reads and rewrites* that file, but only to strip secrets; it never
creates it. So every runner node has to be configured by hand, and the second one wasn't. A configuration that no
code owns will be missing exactly where nobody looked.

The same asymmetry bit twice: the guard's own scenario says "a clean directory is left untouched — nothing is
created", which is right for *stripping* and wrong for *declaring*. The runner must own both halves.

## What changes

`agent-runner/harness/acp-config-dir.js` grows from a stripper into the single owner of the named config directory:

- strip credential keys (unchanged policy — `env.ANTHROPIC_AUTH_TOKEN`, `env.ANTHROPIC_API_KEY`, top-level
  `apiKey` / `primaryApiKey`), and
- **declare the model** from the injected `ANTHROPIC_MODEL` (creating the file when it is absent), and mirror
  `ANTHROPIC_BASE_URL` into `env` when the injected env carries it.

One pass, one write, mode 0600. Everything else in the file is preserved. Still never `$HOME`, still never fails a
spawn, still never rewrites a file it cannot parse.

`agent-runner/harness/registry.js` keeps its single call site — the function is renamed to say what it now does
(`ownAcpConfigDir`).

## What this is not

- Not a model-policy change: the runner declares the model the deployment already declared in `AGENT_RUNNER_ACP_ENV`.
  If that env declares no model, nothing is invented and the directory is left as found.
- Not a credential change: the credential continues to arrive only through the spawn env; the file never gains one.
- Not a fix for the 503 itself: an upstream group that has no account for the declared model still returns 503. This
  change removes the *silent* half — a runner hosting ACP agents can no longer be missing the declaration that makes
  those agents resolvable.
