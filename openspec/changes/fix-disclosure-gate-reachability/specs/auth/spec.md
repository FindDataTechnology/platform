## MODIFIED Requirements

### Requirement: Trust boundary and scope

The documentation SHALL state that forward-auth identity headers are trusted only when the server is reachable exclusively through the configured proxy. This capability SHALL NOT add local passwords or a platform-owned account lifecycle (registration, password reset, account table); identity is always derived from the proxy, the identity provider, a paired device, or the cell's own internal children. At the same time the platform DOES keep: the identity provider's signed session cookie in `logto` mode (required by this spec's own SSO entry, and never a platform-issued credential), per-identity preference rows keyed by the proxy-derived email (model bindings, MCP availability, registry credentials — preferences, not accounts), and whatever multi-user isolation `tenant-cell-runtime` provides. None of those is an account system.

The server SHALL recognize loopback-only internal bridges: the credential of a bridge caller SHALL be BOTH a loopback source address AND the absence of proxied identity headers (`x-forwarded-email`). The address alone MUST NOT be the credential, because in hosted mode the gateway proxies every real user into their cell from loopback while injecting those headers (`gateway/index.js:1107`, `gateway/proxy.js:59`) — an address-only test cannot tell a cell's child from the cell's owner. Each bridge SHALL be enumerated in one table with the identity it stamps, its verb/path scope, and the route-side attribution that keeps a forged caller from acting as a name it supplies; adding or widening one SHALL be treated as widening the trust boundary. A real user's request forwarded through the loopback gateway SHALL keep its own identity, and SHALL never be stamped with a bridge identity.

The table, as implemented (`INTERNAL_BRIDGES` in `server/auth.js` — every matcher composes the same `isInternalChild` guard, so a new bridge cannot arrive with a weaker caller test):

**Internal bridges.**

| Bridge identity | Verb / path scope | Route-side attribution |
| --- | --- | --- |
| `cron@internal` | any verb on `/api/cron` and `/api/cron/*` | routes act on this cell's own jobs |
| `chart-bridge@internal` | any verb on `/api/resources/bind-declared` | acts on the current turn's chart only |
| `delegation@internal` | any verb on `/api/delegation/*` | task engine's manual path, cell-scoped |
| `fleet-architect@internal` | any verb on `/api/fleet-architect/*` | acting owner resolved server-side from the cell context |
| `builder-author@internal` | any verb on `/api/blueprint-author/*` and `/api/pack-author/*` | draft landing only — no approve/publish/mint verb |
| `skill-evolution@internal` | `POST /api/skill-evolution/propose` | propose verb only — evaluate/promote/reject need a real user |
| `persona-evolution@internal` | `POST /api/persona-evolution/propose` | propose verb only, same rule as the skill lane |
| `save-bridge@internal` | any verb on `/api/resources/save-declared` | session resolved server-side |
| `actions-bridge@internal` | `POST /api/actions/propose` | one verb, pending proposals only; the proposer comes from the child's profile env |
| `fleet-bridge@internal` | `POST` on `/api/fleets/report`, `/api/fleets/escalate`, `/api/fleets/dispatch`, `/api/fleets/deputy/queue`, `/api/fleets/deputy/resolve`, `/api/fleets/deputy/escalate-to-owner` | post attributed server-side; the deputy routes are additionally guarded by `deputyGuard` |

The bridge table SHALL NOT be the only ledger. Every entry by which a request can acquire (or be denied) an identity SHALL be recorded in the same requirement, because a door that is not written down is a door nobody audits:

**Auth-exempt prefixes.** A path prefix the gate skips wholesale SHALL be listed with its own credential mechanism and its failure posture. A prefix SHALL authenticate itself before the route reads or returns data; the only prefix that MAY carry no credential is one that serves no data at all (a public asset). A prefix that neither authenticates itself nor is data-free SHALL be gated instead of exempted. The list, as implemented (`AUTH_EXEMPT_PREFIXES` in `server/auth.js`):

| Prefix | Its own credential | Fail posture |
| --- | --- | --- |
| `/chart-assets/` | none — static chart-rendering library, no data | always public |
| `/api/bots/webhook/` | per-bot path secret + the chat platform's signature/decryption | identical refusal for unknown/disabled/bad secret |
| `/api/bots/relay/` | bearer (`BOT` relay token) | 401 |
| `/api/mp/login`, `/api/mp/login-bindcode` | the platform's own `wx.login` code2session exchange (+ bind code) | 503 when MP credentials absent |
| `/api/app/pair`, `/api/app/challenge`, `/api/app/login` | device pairing bind code / device-key challenge signature | 503 when no token secret |
| `/api/ops/` | bearer (`PACK_USAGE_TOKEN`) | 503 unconfigured, 401 wrong |
| `/local-registry/` | bearer (`WANXING_LOCAL_FEED_TOKEN`); loopback-only when never minted | 401 |
| `/api/trial-exec` | `x-facet-token` (internal service credential) | 401 |
| `/api/actions/mandate-verdict` | bearer (`MANDATE_VERDICT_TOKEN`, constant-time) | 503 unconfigured, 401 wrong |

**Gateway machine doors.** A caller that holds no user identity but must still reach a cell SHALL be admitted by a route registered in the gateway BEFORE the cell-proxy catch-all, because the catch-all resolves a user before it can route and therefore refuses every machine caller. Each such door SHALL be listed here with its credential, how it names its target cell, and its failure posture. The credential SHALL be verified before the target header is read; an absent or wrong credential SHALL be refused identically, and a target that does not resolve to an existing cell SHALL be refused rather than falling back to any default cell.

| Door | Its own credential | Target cell resolved from | Fail posture |
| --- | --- | --- | --- |
| `POST /api/actions/mandate-verdict` at the gateway | bearer (`MANDATE_VERDICT_TOKEN`, constant-time) | the deployment-named owner header, read only after the bearer passes | 503 unconfigured, 401 wrong, 404 unknown target — never a default cell |

A door in this table SHALL NOT be replaced by widening `AUTH_EXEMPT_PREFIXES`: that table is a cell-process gate and never runs for a request the gateway has already refused.

**Identity doors.** Every way an identity enters, or a request is admitted without one, SHALL be listed with its credential, the condition under which it counts, and what happens when it fails:

| Door | Credential | Counts when | On failure |
| --- | --- | --- | --- |
| Proxied identity headers (`x-forwarded-email`/`-groups`/`-roles`/`-role-admin`/`-layout`) | gateway secret (`x-cloud-gateway-secret`, constant-time) | hosted mode sets a secret | headers treated as absent entirely |
| Identity-provider session cookie | provider-signed cookie | `AUTH_MODE=logto` | 401 (`/api/`) or redirect (`html`) |
| Mini-program bearer | platform-issued token, verified server-side | MP credentials configured | identity is null |
| Paired device bearer | device key / bind code | device-auth credentials configured | identity is null |
| Internal bridges (the table above) | loopback AND no `x-forwarded-email` | always | falls through to the normal gate |
| Auth disabled | none — the machine owner | auth explicitly off | admin/manage gates admit everyone (documented, never implicit in hosted mode) |
| Cell-owner MCP management | `req.user.email` equals the cell's owner email | hosted cell | 403 |
| Admin gate | admin group membership or the role-admin claim | auth enabled | 403 |
| Business roles (`x-forwarded-roles`) | the same gateway secret as the identity pair | hosted mode | header ignored |
| Deployment layout (`x-forwarded-layout`) | the same gateway secret | hosted mode | malformed value degrades to "no header" |

A shared secret SHALL be compared through one constant-time implementation; a route that re-implements the comparison inline SHALL be treated as drift. Adding, widening, or exempting any entry above SHALL be treated as widening the trust boundary, and the change SHALL update this requirement in the same landing.

#### Scenario: operator enables forward-auth

- **WHEN** an operator enables `AUTH_MODE=forward_auth`
- **THEN** deployment documentation repeats the localhost/firewall trust-boundary requirement

#### Scenario: an internal bridge call keeps the caller's identity honest

- **WHEN** a loopback caller invokes a single-verb internal bridge path
- **THEN** the request SHALL pass the auth gate with a server-derived bridge identity
- **AND** any forwarded identity headers on that request SHALL NOT be trusted
- **AND** a non-loopback caller SHALL still face the full auth gate for the same path

#### Scenario: a proxied user on a bridge path is not the bridge

- **WHEN** a request arrives from a loopback address carrying `x-forwarded-email` (the shape the hosted gateway produces for every real user)
- **THEN** the auth gate SHALL NOT stamp it with any bridge identity
- **AND** it SHALL be authenticated as that user through the normal gate, or refused when the identity cannot be verified
- **AND** the same request without the identity header, from loopback, SHALL still be admitted as the bridge's child caller

#### Scenario: a bridge's body-supplied identity is reachable only from the child

- **WHEN** a bridge route accepts the acting identity from the request body because an internal caller supplies it
- **THEN** that path SHALL be reachable only by a caller satisfying both halves of the bridge credential
- **AND** a proxied user SHALL NEVER be able to name another identity through it

#### Scenario: an exempt prefix authenticates itself

- **WHEN** a path prefix is skipped by the auth gate
- **THEN** the route behind it SHALL verify its own credential before reading or returning data, or the prefix SHALL serve no data at all
- **AND** a prefix with no credential that answers with data SHALL be treated as a defect, not a posture
- **AND** the prefix SHALL be listed in this requirement's table with its mechanism and failure posture

#### Scenario: shared secrets compare in constant time

- **WHEN** any route compares a caller-supplied shared secret against configuration
- **THEN** the comparison SHALL go through the single constant-time implementation
- **AND** a route comparing with an ordinary equality operator SHALL be treated as drift and fixed

#### Scenario: the ledger and the code agree

- **WHEN** a new auth-exempt prefix, identity door, or internal bridge is added to the code
- **THEN** the corresponding table in this requirement SHALL be updated in the same landing
- **AND** a check SHALL fail when the implemented set and the documented set diverge

#### Scenario: 凭据配齐也过不去的那种失败要能在体检里被看见

- **WHEN** `MANDATE_VERDICT_TOKEN` 已注入，但网关未为该路径注册机器门（或 runner 缺 URL）
- **THEN** 体检 SHALL 把披露通道判为 `blocked`，detail 指名是哪一段失败（未配置 / 401 / 超时 / 非 JSON）
- **AND** 体检 SHALL NOT 仅凭环境变量非空就判为可用——「配了凭据」与「通道能答」是两件事

#### Scenario: 机器门的 owner 头只在凭据通过后生效

- **WHEN** 一个不带有效 bearer 的调用在 owner 头上点名某个 cell
- **THEN** 该请求 SHALL 得到 401，且点名不产生任何影响
- **AND** 带有效 bearer 但点名一个不存在的 cell 时 SHALL 得到 404，SHALL NOT 回落到任何默认 cell
- **AND** 两条 cell 各有一条不同策略时，点名 A 的请求 SHALL NOT 拿到 B 的裁决

