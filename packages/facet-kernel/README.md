# @finddatatechnology/facet-kernel

The open-core execution substrate kernel: five host-agnostic route seams
(`harness` / `capability` / `memory` / `economic` / `work`) plus the session
runtime built on them. 壹座 (single-node rich form), 萬星 (multi-machine service
form) and any third-party AI harness are hosts that **consume** this package; the
kernel never depends on a host.

## Routes

| Route | What it gives a host | What the host supplies |
|---|---|---|
| `harness` | adapter contract + registry (`ADAPTER_CAPABILITIES`, `assertAdapter`, `createHarnessRegistry`) | the adapters (dsh, ACP, …) |
| `capability` | pack format + manifest validation (`resolvePackId`, `validatePackManifest`) | where a pack installs |
| `memory` | user-root client seam (`createMemoryRoute`) or direct HTTP to a memory server (`createHttpMemoryRoute`) | the client, or `{baseUrl, token}` |
| `economic` | provider interface (`createEconomicRoute`) — host injects its own provider; kernel's internal credential chain is reference-only | the provider |
| `work` | task envelope + closed state set + cadence engine + dispatch + workbench leases + evidence settlement + the local ledger seam (`createWorkEngine`, `createWorkStore`, `parseCadence`, `dispatch`, `evaluateEvidence`) | **executors** (`tool` or `harness`) and the `tick(now)` call — the kernel owns the clock contract, never a second timer |
| `session` | turn loop + adapter lifecycle + provider resolution (`createSession`) + the built-in dsh profile/adapter | adapters (or `dshClientFactory`), a spawn transport |

## Install and use

```js
import { createKernel, kernelSummary } from "@finddatatechnology/facet-kernel";

const kernel = createKernel({
  adapters: { dsh: (opts) => makeDshAdapter(opts) },
  memoryClient,          // optional; route degrades open without it
  economicProvider,      // optional; without it the economic route is degraded
  workStore,             // optional; memory backend (ephemeral) when omitted
});

kernel.harness.create("dsh", { key, spawnSpec });
kernel.work.declare({
  schema: "run-card/1",
  id: "daily-report",
  input: { prompt: "produce the daily report" },
  requires: { capabilities: [] },
  acceptance: [{ id: "ran", kind: "command-succeeds" }],
  budget: {},
  deadline: { seconds_max: 600 },
  allowed_harnesses: [],
  cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai" },
});
await kernel.work.tick(Date.now());   // the host owns the clock; import owns none
kernelSummary();                       // { ok, routes, missing, degraded }
```

The work engine is a pure state machine: **import starts no timer**. A host
embedding it calls `tick(now)` from its own loop; a bare machine uses the
driver:

```bash
npx @finddatatechnology/facet-kernel up --root ~/.facet --space default
# FACET_WORK_TOOL_ENDPOINT / FACET_WORK_TOOL_NAME wire a tool executor
```

One scheduling space has at most one tick source (CAS tick lease). A second
driver gets a structured `BUSY` naming the current holder. Unknown / absent
capabilities degrade **open** (unknown ≠ present), and an unknown evidence
verdict is never reported as pass.

## Open-core boundary

This package is the kernel: protocol, local runtime entry, pack format, memory
format, adapter contract, and the **single-machine** work engine. Paid services
(hosted execution, multi-machine serving, corpus/curated data, the managed
model×subscription router, market matching) sit **above** it and are not part of it.

## Work route: tasks, cadence, one clock

Scheduling is the kernel's, not the host's. The engine is a pure state machine:
`tick(now)` takes the instant from its caller, import starts no timer, and a
**tick lease** makes a second clock in the same space a structured `busy` refusal
instead of a double fire.

```js
import { createWorkEngine, createToolExecutor } from "@finddatatechnology/facet-kernel/work";

const engine = createWorkEngine({
  space: "cell-a",                     // one scheduling space = one clock
  executors: [createToolExecutor({ name: "local-tool", endpoint: "http://127.0.0.1:7331/rpc" })],
});

engine.declare({
  id: "nightly-report",
  input: { tool: "report.build", arguments: { day: "today" } },
  requires: { kind: "tool", capabilities: [] },
  acceptance: [{ id: "exit", kind: "exit-code", expect: 0 },
               { id: "body", kind: "output-contains", value: "OK" }],
  budget: {},
  deadline: { withinMs: 600000 },
  cadence: { cron: "0 3 * * *", tz: "Asia/Shanghai" },
});

await engine.tick(Date.now());         // the caller owns the clock
```

No AI harness is required for a `tool` task. With nothing that satisfies
`requires`, the task settles `not_executed` + `no_executor` and the queue keeps
moving — nothing is silently skipped and nothing pretends to have run.

The local driver is the only place an OS timer exists:

```bash
facet-kernel declare --card ./card.json --root ~/.facet
facet-kernel tick --once --root ~/.facet
facet-kernel up --interval-ms 30000 --root ~/.facet      # SIGTERM stops it cleanly
FACET_WORK_TOOL_ENDPOINT=http://127.0.0.1:7331/rpc facet-kernel tick --once
```

Boundaries this route refuses to blur:

- **one tick source per space** — the second one gets `{busy: true, holder}`;
- **states are the eight from `agent-run-ledger`** — host words (`queued`,
  `running`, `done`, `failed`, `interrupted`) are a read-side mapping only;
- **unknown ≠ pass** — a predicate that cannot be judged stays `unknown`;
- **cadence is three portable forms** — 5-field cron with an explicit IANA `tz`,
  an absolute instant, or `every` 1–200 × minute/hour/day/week with an anchor;
  6-field/seconds/macros/epoch numbers are refused with the legal shapes.

## Self-check

```bash
<<<<<<< HEAD
node scripts/self-check.mjs   # asserts the five route seams resolve + no timer on import; not a test runner
```

## Session runtime and the built-in dsh harness

`session.js` is the turn loop: one adapter lifecycle (`start → turn* → stop`),
a provider resolved through the economic route, and an `info()` surface
(`{name, capabilities, provider:{kind, api, model}}` — never the secret). The
adapter contract is `turn(sessionId, text, options)`; the session calls it that
way, so it drives the host's real adapters unchanged.

```js
import { createSession, createHarnessRegistry } from "@finddatatechnology/facet-kernel";

const session = createSession({
  harness: createHarnessRegistry({ adapters: { dsh: createDshAdapterFactory({ clientFactory }) } }),
  key: "dsh",
  spawnSpec: { profile, cwd, provider: "deepseek-official", model: "deepseek-flash" },
  provider: { api: "deepseek", baseUrl, apiKey, model: "deepseek-flash" }, // BYOK — first tier, never falls back
});
await session.turn("say hi");
await session.stop();
```

`provider.api` selects the wire: `anthropic` → `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN`,
`openai` → `OPENAI_BASE_URL`/`OPENAI_API_KEY`, `deepseek` → `DEEPSEEK_BASE_URL`/`DEEPSEEK_API_KEY`. The
credential is projected onto the spawn env; an explicit `spawnSpec.provider` wins over the
credential's default so a profile can name its route.

### dsh: kernel ships the profile, host ships the transport

`dsh-profile/` is a minimal runnable profile — three scaffold files around the standalone
`@deepseek-ai/dsh-sdk-minimal` bundle. `materializeDshProfile({home, name, modulesDir})` writes it
into a host's `$DSH_HOME/profiles/<name>` and links the dsh module tree. The adapter
(`createDshAdapterFactory`) needs only a host `clientFactory` of shape
`({args, cwd, env}) => client` (client: `start/initialize/subscribe/prompt/pid/stop`).
See `dsh-profile/README.md` for exactly which fields were kept and which 壹座-private
dependencies were dropped.

### Verification

```bash
node --test packages/facet-kernel/src/session.test.js          # unit (CI lane)
node --test packages/facet-kernel/src/dsh-contract.test.js    # dsh vs the shared turn contract
node --test test/facet-kernel-acp-contract.test.mjs           # ACP vs the SAME contract (skips w/o agent)
node scripts/verify-facet-kernel-offline.mjs                  # 5.1: BYOK + offline + one turn (acp & dsh)
```

The contract both harnesses are held to lives in `src/turn-contract.js` — one assertion set,
no harness branch.

## Session supervision

Long agent turns can HANG: the promise never settles, the process sits near 0%
CPU, no delta arrives. That is normal for LLM agents — and killing the process
on the first stall throws away context and partial work. The kernel therefore
recovers in TIERS, most-context-preserving first:

```
direct → nudge → resume → restart → escalated
```

| tier | keeps | loses | needs (adapter capability) |
| --- | --- | --- | --- |
| direct | everything | — | — |
| nudge | transcript + process memory + finished tool results | the interrupted model call | `cancel` |
| resume | agent-side transcript + workspace | process memory | `resume` |
| restart | workspace + host seed | transcript + process memory | `reset` |
| escalated | — (an honest dead end; the ledger settles `blocked`) | — | — |

- **Clocks** (`DEFAULT_LIMITS`): a pulse clock (text delta or `onPulse` —
  thought/tool/plan/usage all count), a TOOL clock (an open tool call raises
  the threshold: a 15-minute build is not a stall), a per-attempt hard cap, and
  a total budget across attempts. `cancelGraceMs` bounds the wait for a
  cancelled turn to settle before the next tier.
- **The plan comes from the adapter's REAL capabilities**
  (`session.capabilities().control`). A tier the adapter cannot honour is
  skipped and the skip is recorded (`skipped: [{tier, reason}]`) — pretending to
  recover is worse than not recovering.
- **The kernel is host-agnostic**: no `child_process`, no `fs`. The restart
  seed is injected by the host (`opts.seed`) and rendered here.
- **Reading the counters** (`sup.stats()`): `byTier` shows how often each tier
  ran; `skipped` shows why higher tiers never got a chance. `nudge`/`resume`
  climbing over days means the provider or the network is flaky; `escalated`
  always climbing means the turn budget (`attemptTimeoutMs`) is too short for
  the work, raise it before widening tiers.

Tuning: all limits are per-instance and per-turn overridable
(`createSessionSupervisor(session, {...})`, `runTurn(text, {...})`).
`TIDE_TURN_SUPERVISION=off` restores the old single bare turn.

Tests live in the host repo: `test/facet-work-*.test.mjs` (store contract on
both backends, cadence rejection surface, tick replay, no-executor path,
evidence three-state, ledger single-book, import purity).
