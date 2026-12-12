# dsh-profile — the kernel's minimal dsh profile scaffold

A runnable dsh profile for a **generic host**: enough to boot the JSON-RPC
runtime and run one agent turn with a host-injected model provider, and
nothing else. It is the kernel-side answer to the design's open question
("what minimal fields does a run need + where is provider injection?").

## What this is

Three scaffold files materialized into `$DSH_HOME/profiles/<name>/`:

| File | Content | Why it is the minimum |
|---|---|---|
| `package.json` | `dsh.profile.bundles: ["@deepseek-ai/dsh-sdk-minimal"]` | one bundle composes the **complete** Cordis tree (JSON-RPC app, agent loop, tools, JSONL sessions). No base bundle, no product bundles. |
| `cordis.yml` | `[]` | the profile root; the tree arrives as patch layers, never here. |
| `cordis.patch.yml` | `[]` | overlay above the bundle. Empty — the kernel adds nothing host-specific. |

Verified boot (2026-12-09): `dsh --profile facet-kernel` with only these three
files answers `initialize` as `deepseek-harness-sdk-runtime`, and a
`session/prompt` settles on `session.status idle` with assistant text — the
whole turn served by a local Messages-API stub, no network.

## Provider injection seam (kept)

The seam is exactly two fields plus the initialize route; nothing about a
provider is baked into the profile:

| Field | Where | Meaning |
|---|---|---|
| `DEEPSEEK_BASE_URL` | spawn env | Messages-API root (the bundle's adapter appends `/v1/messages`). A non-official root also disables the official `/models` listing. |
| `DEEPSEEK_API_KEY` | spawn env | sent as `x-api-key`; missing → `MISSING_CREDENTIAL` at request time. |
| `provider` + `model` | `initialize` request | the route name (`deepseek-official`, the one route this tree registers) and the model id. |

`DSH_CONTEXT_WINDOW` and `DSH_SYSTEM_PROMPT` are bundle-level env knobs
(capacity fallback and persona). They are inherited from the bundle, not
profile fields; a host that wants a different persona passes its own `--patch`.

## What was dropped from `dsh-profile-template/` (壹座 private)

The template is a 壹座 deployment profile. Everything below was removed
because a third-party host has no 壹座 services behind it:

- **`@platform/supply-probe-bundle`** — a private bundle name; unresolvable
  outside 壹座. A profile that lists it cannot boot on a plain machine.
- **`@deepseek-ai/dsh-base`** — 壹座 composes base + platform patches. The
  `dsh-sdk-minimal` bundle is a *standalone* tree ("does not layer over
  dsh-base"); keeping base would add the whole product host plane (web, jobs,
  skills, subagents, telemetry) for no turn capability.
- **all 15 `platform-*.js` bridges** (`preset`, `permission`, `notify`,
  `connector`, `matters`, `plugin-supply`, `serving-questions`,
  `user-questions`, `save-library`, `chart-bind`, `tool-search`,
  `tool-scope`, `tool-description`, `cost-attribution`) — each imports 壹座
  server modules or registers a service that only exists there. They are
  profile *plugins*, not turn machinery.
- **`bot-notify.js`, `connector-tools.js`, `matter-tools.js`** — tool modules
  behind those bridges (same reason; the runtime declines them as
  `not-configured`, which is useless surface without the host executor).
- **`standard.agent.cordis.yml`** — the deployment persona (`@deepseek-ai/dsh-persona`
  prefix/suffix) and the `dsh-tool-ask-user` row. A deployment choice, not a
  boot requirement; a host that wants it passes `--patch`.
- **`pnpm-workspace.yaml`** — only consulted by `dsh plugin` package
  operations. A runtime-only boot/turn does not read it (verified: the probe
  booted and answered without it).
- **the template's extra `sdk-jsonrpc-server` insert** — redundant here:
  `dsh-sdk-minimal`'s own patch already inserts the JSON-RPC server row with
  its `inject: [sdkAppStartup, loader]` wiring.

## What still depends on the host (not in this scaffold)

- **`$DSH_HOME`** — the profile is a *name* under `profiles/`; the home is the
  host's (per-user or per-cell) directory.
- **module tree** — the dsh loader resolves the bundle from
  `$DSH_HOME/profiles/node_modules`. A host must link or install the dsh
  packages there (`materializeDshProfile({ modulesDir })` does the symlink).
  This is the same reason 壹座 links its read-only matrix tree.
- **transport** — the kernel adapter never spawns processes itself: the host
  injects a `clientFactory` (its own `HarnessClient`/spawn policy).
- **cwd / patch overlays / provider route name** — spawn-spec fields, set by
  the host.
