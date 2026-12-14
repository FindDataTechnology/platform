# facet-tide

> **Spec-driven coding orchestration, built on [facet](https://github.com/FindDataTechnology/facet).**
> Turn OpenSpec changes into gated, AI-agent-executed waves — then settle each task on evidence, not on an agent's say-so.

`tide` is to *doing* what [OpenSpec](https://github.com/Fission-AI/OpenSpec) is to *specifying*: OpenSpec captures a change as a spec, tide takes that change and drives it to a real, verified result. Each task runs in a real AI harness (an ACP agent such as Claude Code, doubao, qwen, …), then passes a **deterministic gate** — CI verdict, acceptance probes, file whitelist, `openspec validate --strict` — before it may be reported done.

```
 change (spec)  ──dispatch──▶  wave  ──▶  task  ──▶  ACP agent runs  ──▶  gate
 (openspec)                   (ledger)             (facet chat)        pass|fail|unknown
```

## Why

AI agents finish turns and *claim* success. A claim is not evidence. tide makes "done" mean "the gate passed on real evidence":

- **Ledger, not a temp file** — every wave and task in one SQLite ledger (`~/.facet/tide.db`), queryable at any time.
- **A gate, not a green check** — `pass` only when every machine check agrees; `unknown` when it couldn't judge, and **`unknown` never counts as pass**.
- **A real harness, not a stub** — turns run through [facet](https://github.com/FindDataTechnology/facet), which resolves the harness (Claude Code / doubao / qwen / …), BYOK credentials, and resumable ACP sessions.

## Built on facet

tide is a peer of `facet`, not a fork of it. It declares `facet` as a **peerDependency** and talks to it through its command surface (`FACET_BIN`, default `facet`):

- runs a task turn via `facet chat --harness <h> --json`,
- resolves the harness via `facet harness` (global default / per-pack / per-agent),
- shares the `~/.facet/tide.db` ledger.

So anything facet can drive, tide can orchestrate; and tide carries none of facet's runtime code.

## Quick start

```bash
npm i -g @finddatatechnology/facet-tide      # installs the `tide` command
facet --version                              # tide needs facet on PATH (its peer)
tide help
```

Dispatch a backlog of OpenSpec changes into a wave and watch it settle:

```bash
tide dispatch --changes my-change --repo /path/to/repo --cwd /path/to/worktree --harness doubao
tide status            # waves + task counts + live?
tide list              # tasks: id / change / status / gate verdict
tide show <taskId>     # one task + its event trail
tide ask <taskId> "how is it going?"   # follow up on the SAME worker session
```

If you have facet installed, `facet tide …` is the same entry — no separate install needed there.

## Command surface

| Command | What it does |
|---|---|
| `tide status [--json]` | list waves: id / fleet / status / task counts / live |
| `tide list [--wave <id>]` | list tasks: id / change / status / gate verdict |
| `tide show <taskId>` | one task + its event trail |
| `tide events <taskId>` | raw `task_events` |
| `tide dispatch --changes a,b --repo <r> --cwd <w> [--harness <h>] [--runner facet\|acp]` | dispatch a backlog into a wave |
| `tide ask <taskId> "text"` | follow up on a running/finished worker (resumes its facet chat session) |

Read commands all accept `--json` for AI/CI consumption.

## The gate (read this before trusting a result)

Every task settles through a deterministic gate. The verdict is one of:

| Verdict | Meaning | Counts as done? |
|---|---|---|
| `pass` | every check agreed on real evidence | **yes** |
| `fail` | a check definitively disagreed | no |
| `unknown` | it *could not judge* (e.g. CI not wired, page unreachable) | **no — never treated as pass** |

`tide show <taskId>` names each check's status and why. A turn that ends but whose gate is `unknown` is **not** done — it stays re-runnable.

## Requirements

- Node.js ≥ 22 (the facet CLI runtime).
- `facet` on PATH (`npm i -g @finddatatechnology/facet`).
- One ACP harness for real turns (Claude Code, doubao, qwen, …); facet selects it.

## License

MIT — see [LICENSE](LICENSE).

---

[tide](https://github.com/FindDataTechnology/facet-tide) is part of the [FindData](https://www.finddatatech.cloud) family, under the **Facet (谦面)** line — alongside [OpenSpec](https://github.com/Fission-AI/OpenSpec) for spec-driven development.
