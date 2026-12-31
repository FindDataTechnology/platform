// ── Agent-runner configuration (add-a2a-agent-serving D2/D10) ───────────────
//
// One place that reads the runner's env so the rest of the service stays
// injection-friendly for tests. Everything has a default that makes an inert
// local boot possible; production values come from the compose env file
// (DEPLOY.md runbook).

import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

function parseStringArray(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return [];
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error(`DSH_BIN_ARGS is not valid JSON: expected an array of strings`);
  }
  if (!Array.isArray(doc) || doc.some((a) => typeof a !== "string" || !a)) {
    throw new Error(`DSH_BIN_ARGS must be a JSON array of non-empty strings`);
  }
  return [...doc];
}

// Deployment-level fd-memory credential file: keeps the bearer token out of the
// launchd plist and the repo. The file uses the `export KEY="value"` shape
// fd-memory already ships (~/.yongyi/env). Read only when the explicit url/token
// env vars are unset; any read failure degrades to "no mount", never a boot
// failure. Identity picks YONGYI_TOKEN_<IDENTITY> (default CLAUDE_CODE).
function memoryCredentialFrom(file, identity) {
  const want = String(identity || "claude-code").trim().toUpperCase().replace(/-/g, "_");
  try {
    const text = readFileSync(String(file), "utf8");
    const pick = (key) => {
      const m = text.match(new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*"?([^"\\n]*)"?`, "m"));
      return m ? m[1].trim() : "";
    };
    return { url: pick("YONGYI_URL"), token: pick(`YONGYI_TOKEN_${want}`) };
  } catch {
    return { url: "", token: "" };
  }
}

// The platform bot relay's default address: the pack gateway's origin plus the
// relay route (add-agent-notifications D3). Empty when no pack gateway is
// configured — the notify face then declines not-configured.
function relayFromPacks(env) {  const base = String(env.AGENT_RUNNER_PACKS_URL || env.AGENT_SERVING_PACKS_URL || "");
  if (!base) return "";
  try {
    return new URL("/api/bots/relay/send", base).toString();
  } catch {
    return "";
  }
}

// ACP command allowlist (add-harness-adapter D5): JSON object, harness name →
// non-empty argv array. Kept here (not in harness/registry.js) so the parse
// failure surfaces at config load — the boot refuses before any child spawns.
function parseAcpCommands(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return {};
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`AGENT_RUNNER_ACP_COMMANDS is not valid JSON: ${e.message}`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error("AGENT_RUNNER_ACP_COMMANDS must be a JSON object mapping harness name → [command, ...args]");
  }
  const out = {};
  for (const [name, argv] of Object.entries(doc)) {
    if (!Array.isArray(argv) || argv.length === 0 || argv.some((a) => typeof a !== "string" || !a)) {
      throw new Error(`AGENT_RUNNER_ACP_COMMANDS['${name}'] must be a non-empty array of strings`);
    }
    out[name] = [...argv];
  }
  return out;
}

// ACP environment injection (add-harness-adapter D3): JSON object of env
// name → value. Values are secrets — never logged, never echoed.
function parseAcpEnv(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return {};
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`AGENT_RUNNER_ACP_ENV is not valid JSON: ${e.message}`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error("AGENT_RUNNER_ACP_ENV must be a JSON object mapping env name → value");
  }
  const out = {};
  for (const [name, value] of Object.entries(doc)) {
    if (typeof value !== "string" || !name) throw new Error(`AGENT_RUNNER_ACP_ENV['${name}'] must be a string value`);
    out[name] = value;
  }
  return out;
}

export function loadConfig(env = process.env) {
  return {
    repoRoot,
    // Where private per-agent DSH_HOMEs and skill compose roots live. A
    // volume in compose; a tmp dir in tests.
    homeRoot: env.AGENT_RUNNER_HOME || path.join(repoRoot, "runner-home"),
    // Per-child memory hard limit (add-child-memory-guard): one runaway child
    // must not OOM the whole pod. 0 disables the guard; default 1GB.
    childMemLimitMb: (() => {
      const raw = env.AGENT_RUNNER_CHILD_MEM_LIMIT_MB;
      return raw != null && raw !== "" && Number.isFinite(Number(raw)) ? Math.max(0, Number(raw)) : 1024;
    })(),
    // Per-child resource boundary (story us-wxr-child-isolation,
    // us-wxr-child-isolation-enforced): opt-in only.
    // Default OFF keeps spawn spec/env/args byte-identical to the legacy path
    // (telemetry then records isolation=off). When ON every child is armed
    // with its own memory + CPU ceiling: Linux cgroup v2, Windows native Job
    // Object (KILL_ON_JOB_CLOSE + memory/CPU limits), otherwise the per-child
    // portable RSS/CPU watchdog (same side-effect scope: exceeding the ceiling
    // terminates only that child tree).
    childIsolation: ["1", "true", "yes", "on", "enabled"].includes(String(env.AGENT_RUNNER_CHILD_ISOLATION ?? "").trim().toLowerCase()),
    childIsolationMemoryMb: num(env.AGENT_RUNNER_CHILD_ISOLATION_MEMORY_MB, 1024),
    childIsolationCpuPercent: num(env.AGENT_RUNNER_CHILD_ISOLATION_CPU_PERCENT, 100),
    childIsolationPollMs: num(env.AGENT_RUNNER_CHILD_ISOLATION_POLL_MS, 500),
    childIsolationBackend: String(env.AGENT_RUNNER_CHILD_ISOLATION_BACKEND || "auto").trim().toLowerCase() || "auto",
    childIsolationCgroupRoot: String(env.AGENT_RUNNER_CHILD_ISOLATION_CGROUP_ROOT || "/sys/fs/cgroup").trim() || "/sys/fs/cgroup",
    port: num(env.AGENT_RUNNER_PORT, 8790),
    // Bind host for the ops listener and every agent A2A listener. Cloud
    // deployments leave it unset (0.0.0.0, the historical behavior, byte for
    // byte); the desktop fleet plugin injects 127.0.0.1 so a home machine
    // never exposes agent ports to the LAN (openspec: desktop-fleet-runner).
    host: String(env.AGENT_RUNNER_HOST || "0.0.0.0"),

    // Desktop seat self-report (add-desktop-fleet-runner ③): rides
    // runner_stats as `desktop` — the board consumer excludes desktop seats
    // from every cloud control decision.
    desktopMode: ["1", "true", "yes"].includes(String(env.AGENT_RUNNER_DESKTOP || "").toLowerCase()),

    // Registry (the runtime distribution plane — design D2/ADR-0004).
    registryUrl: (env.AGENT_SERVING_REGISTRY_URL || env.REGISTRY_URL || "").replace(/\/+$/, ""),
    registryToken: env.AGENT_SERVING_REGISTRY_TOKEN || env.MARKET_REGISTRY_TOKEN || "",
    // The MCP-gate credential: the wire line's commercial servers sit behind
    // the gateway's caller-mapping preflight, which the shared registry
    // token's identity does not pass (live 2026-10-22: fd-wire servers
    // answered 402 CALLER_NOT_MAPPED and served members read every channel
    // "disconnected"). Falls back to the registry token, so deployments
    // without the wire servers keep the one-credential posture.
    mcpToken: env.AGENT_SERVING_MCP_TOKEN || env.AGENT_SERVING_REGISTRY_TOKEN || env.MARKET_REGISTRY_TOKEN || "",
    // Poll cadence; spec bound is "effective within five minutes".
    pollSecs: num(env.AGENT_RUNNER_POLL_SECS, 60),

    // LLM defaults (ADR-0019, superseding design D8's runner-level single
    // model): the runner's deployment-level DEFAULT model — a deployment
    // whose descriptor records `effective_model` (per-agent service config)
    // runs on that instead; provider stays runner-level, the model string
    // resolves through the routing store.
    provider: env.AGENT_RUNNER_PROVIDER || "deepseek-official",
    model: env.AGENT_RUNNER_MODEL || "deepseek-v4-flash",

    // Gateway-injected backend credential (design D6): when set, every
    // inbound request (card + JSON-RPC) must carry it as a Bearer token, so
    // direct-to-runner calls that skipped the registry gateway are rejected.
    // Empty = dev mode (warn once, accept) — production sets it.
    backendToken: env.AGENT_RUNNER_BACKEND_TOKEN || "",

    // Child lifecycle (add-agent-residency): residency is the default — there
    // is NO idle reap timer anymore. The warm zone governs: when the host
    // memory budget would be exceeded, the idle-most resident is demoted
    // (process stopped, home/state on disk, next touch re-warms in seconds).
    // Concurrency stays bounded with queueing; upgrade/undeploy drain as before.
    maxChildren: num(env.AGENT_RUNNER_MAX_CHILDREN, 4),
    // Shared tenant quota ledger (us-wxr-tenant-quota-shared): when the
    // PostgreSQL URL is set, every runner replica pointing at the same
    // database/schema arbitrates per-tenant slots against one shared ledger
    // instead of each replica counting its own quota. Unset = in-process
    // default (us-wxr-tenant-fairness), unchanged.
    tenantQuotaPgUrl: String(env.AGENT_RUNNER_TENANT_QUOTA_PG_URL || "").trim(),
    tenantQuotaPgSchema: String(env.AGENT_RUNNER_TENANT_QUOTA_PG_SCHEMA || "public").trim() || "public",
    // Queue wait timeout (us-wxr-tenant-quota-shared A2): a queued request
    // older than this many milliseconds is rejected with code
    // TENANT_QUEUE_TIMEOUT. Unset/0 = wait without a deadline (legacy).
    tenantQueueTimeoutMs: num(env.AGENT_RUNNER_TENANT_QUEUE_TIMEOUT_MS, 0) > 0 ? num(env.AGENT_RUNNER_TENANT_QUEUE_TIMEOUT_MS, 0) : null,
    // Slot heartbeat TTL reclaim (us-wxr-tenant-slot-reclaim): a shared-ledger
    // slot whose heartbeat is not renewed within this window is reclaimed on
    // the next admission / waiter poll, so a killed runner cannot hold a tenant
    // slot forever. Default 60s; 0 disables expiry (legacy: slots live until
    // released). The heartbeat renews the held slots at TTL/3 by default.
    tenantSlotTtlMs: env.AGENT_RUNNER_TENANT_SLOT_TTL_MS === undefined || String(env.AGENT_RUNNER_TENANT_SLOT_TTL_MS).trim() === "" ? 60_000 : num(env.AGENT_RUNNER_TENANT_SLOT_TTL_MS, 0) || null,
    tenantSlotHeartbeatMs: num(env.AGENT_RUNNER_TENANT_SLOT_HEARTBEAT_MS, 0) > 0 ? num(env.AGENT_RUNNER_TENANT_SLOT_HEARTBEAT_MS, 0) : null,
    // Background expiry sweep (us-wxr-tenant-slot-sweep): an expired slot is
    // reclaimable on the next admission/poll anyway, but a tenant with NO
    // traffic would keep a dead runner's row until someone knocks. The sweep
    // reclaims on a timer so quota accounting is right even in an idle fleet.
    // Unset → default slotTtl/2 (min 1s); explicit 0 disables the timer
    // (lazy reclaim on the next admission/poll only).
    tenantSlotSweepMs:
      env.AGENT_RUNNER_TENANT_SLOT_SWEEP_MS === undefined || String(env.AGENT_RUNNER_TENANT_SLOT_SWEEP_MS).trim() === ""
        ? null
        : num(env.AGENT_RUNNER_TENANT_SLOT_SWEEP_MS, 0),
    // Waiter poll ceiling (us-wxr-tenant-queue-wakeup A2): the exponential
    // backoff cap used when a NOTIFY is lost; wakeups reset it to the base
    // poll. Default 1000ms; only bounds worst-case admit latency without
    // notifications.
    tenantQueueMaxPollMs: num(env.AGENT_RUNNER_TENANT_QUEUE_MAX_POLL_MS, 0) > 0 ? num(env.AGENT_RUNNER_TENANT_QUEUE_MAX_POLL_MS, 0) : null,
    drainMs: num(env.AGENT_RUNNER_DRAIN_SECS, 300) * 1000,
    // 结构化输入面（add-input-request-cards D2）：ACP 子进程的 MCP 只认 http
    // 行，所以这里给出平台侧端点与共享令牌。两者缺一就不挂该工具（degrade
    // open：agent 少一个工具，而不是多一个连不上的地址）。
    inputRequestMcpUrl: String(env.INPUT_REQUEST_MCP_URL || "").trim(),
    inputRequestMcpToken: String(env.INPUT_REQUEST_MCP_TOKEN || "").trim(),
    // 应答归属（add-acp-input-request-owner 2.2）：**优先级在这里定死，改这条要看两个读者**——
    // `compose-acp.js` 的 `inputRequestOwnerOf(descriptor, config)` 与 `manager.js` 的
    // `#spawnAcpChild`，两边同一个顺序：
    //   descriptor.deployer_email（部署会话身份；同一台 runner 上不同人的 agent 各归各人）
    //     → 这个环境变量（部署级兜底；一个人替整台 runner 兜住）
    //     → 空（不挂该工具：没有归属的卡没人能答，fail-closed）
    // 环境变量**不得反过来盖 descriptor**——那会把同一台上不同人部署的 agent 全归到一个人，
    // 正是本 change 要淘汰的旧姿态（2026-11-12 验收临时期用过，验完已撤）。
    inputRequestMcpOwner: String(env.INPUT_REQUEST_OWNER_EMAIL || "").trim().toLowerCase(),
    // Deployment default turn budget (add-serving-budgets): the per-turn
    // ceiling for roles whose descriptor carries no effective_budget_minutes.
    // Over it the turn is hard-stopped either way — the env value is the
    // default bound, not a separate timeout regime.
    turnTimeoutMs: num(env.AGENT_RUNNER_TURN_TIMEOUT_MS, 180_000),
    // External contexts (facade-derived `wx:` ids) are short-lived by
    // contract (add-wanxing-serving-api): their sessions reap after this much
    // idle. Rhythm day-sessions and internal contexts never reap.
    externalContextTtlSecs: num(env.AGENT_RUNNER_EXTERNAL_CONTEXT_TTL_SECS, 86_400),

    // Warm-zone budget (design D1). Footprint = sampled RSS when the harness
    // exposes a pid, else the fixed per-agent cost (the planning number from
    // the residency probe: 96MB; recalibrate on Linux hosts — see the ops runbook).
    budgetMb: num(env.AGENT_RUNNER_RESIDENT_BUDGET_MB, 3072),
    agentCostMb: num(env.AGENT_RUNNER_AGENT_COST_MB, 96),
    // Pod co-hosting (add-dsh-pod-adapter): same-pack serving agents share ONE
    // dsh process (the process floor ~100-180MB is amortized across members —
    // the arithmetic behind hundreds of long-tail agents). 0 = solo, the
    // byte-identical legacy shape (one process per deployed role); 1 = eligible
    // packs co-host (billing-key/secret/persona/notify-channel gates fall back
    // to solo per member, never refusing a deployment).
    podMode: env.AGENT_RUNNER_POD_MODE === "1",
  // Fleet memory (add-fleet-memory-v1): platform-seam capture + MCP mount.
  // Default off — byte-identical runner behavior until explicitly enabled.
  memoryEnabled: env.AGENT_RUNNER_MEMORY_ENABLED === "1",
  // mount needs only url+token. FACET_MEMORY_* is the deployment-level alias the
  // broker plist carries, so a runtime that knows its fd-memory endpoint does
  // not have to repeat it under the AGENT_RUNNER_* names to get the MCP mount
  // and the recall preface (close-acp-memory-loop: an unset mount silently turns
  // "use memory_query" instructions into a promise the agent cannot keep).
  memoryUrl: String(
    env.AGENT_RUNNER_MEMORY_URL
    || env.FACET_MEMORY_URL
    || (env.FACET_MEMORY_CREDENTIAL_FILE ? memoryCredentialFrom(env.FACET_MEMORY_CREDENTIAL_FILE, env.FACET_MEMORY_IDENTITY).url : "")
    || "",
  ).replace(/\/+$/, ""),
  memoryToken: env.AGENT_RUNNER_MEMORY_TOKEN
    || env.FACET_MEMORY_TOKEN
    || (env.FACET_MEMORY_CREDENTIAL_FILE ? memoryCredentialFrom(env.FACET_MEMORY_CREDENTIAL_FILE, env.FACET_MEMORY_IDENTITY).token : "")
    || "",
  // close-acp-memory-loop: mount needs only url+token (memoryMount in
  // manager.js); capture needs ENABLED on top. Recall preface and the durable
  // spool are separate switches so each can be turned off alone.
  memoryPrefaceEnabled: env.AGENT_RUNNER_MEMORY_PREFACE !== "0",
  memoryPrefaceChars: num(env.AGENT_RUNNER_MEMORY_PREFACE_CHARS, 1200),
  memorySpoolPath: env.AGENT_RUNNER_MEMORY_SPOOL || "",
  // Observation summary caps (fix-memory-capture-p0 D3): truncation happens at
  // this seam; fd-memory re-sanitizes and re-caps at 2000 on its side.
  memoryIntentMax: num(env.AGENT_RUNNER_MEMORY_INTENT_MAX, 500),
  memoryArgsMax: num(env.AGENT_RUNNER_MEMORY_ARGS_MAX, 600),
  memoryResultMax: num(env.AGENT_RUNNER_MEMORY_RESULT_MAX, 800),
    // A pod's warm-zone planning floor (M2 measurement: boot peak 172-185MB,
    // settled 89-116MB — idle sessions cost ≈0 marginal). Counts ONCE per pod,
    // never per member.
    podCostMb: num(env.AGENT_RUNNER_POD_COST_MB, 160),
    // Per-pod in-flight turn bound. Turn-close serialization is PROCESS-level
    // on this dsh line (probe-concurrent-turn-close: two sessions, each with
    // its own agent context, still starve — 0.2.0-rc.2/0.2.1-a1), so a pod
    // cannot promise members independent turn convergence; 1 lane makes the
    // coupling deterministic (queued turns, never failed, never preempted).
    podMaxInflight: num(env.AGENT_RUNNER_POD_MAX_INFLIGHT, 1),
    sampleSecs: num(env.AGENT_RUNNER_SAMPLE_SECS, 30),
    // Hysteresis: a child spawned within this window is not a demotion
    // candidate unless the budget is hard-exceeded (x hardBudgetFactor).
    demoteCooldownMs: num(env.AGENT_RUNNER_DEMOTE_COOLDOWN_SECS, 600) * 1000,
    hardBudgetFactor: Number(env.AGENT_RUNNER_HARD_BUDGET_FACTOR) > 1 ? Number(env.AGENT_RUNNER_HARD_BUDGET_FACTOR) : 1.2,

    // Work rhythm (design D2/D3): the scheduler tick and the timezone daily
    // entries fire in.
    rhythmTickMs: num(env.AGENT_RUNNER_RHYTHM_TICK_SECS, 30) * 1000,
    tz: env.AGENT_RUNNER_TZ || "Asia/Shanghai",
    // Day rollover (design D4): digest prompt cap and the external archive
    // target (NFS/object volume mounts here).
    digestMaxChars: num(env.AGENT_RUNNER_DIGEST_MAX_CHARS, 512),
    archiveDir: env.AGENT_RUNNER_ARCHIVE_DIR || path.join(env.AGENT_RUNNER_HOME || path.join(repoRoot, "runner-home"), "agent-archive"),
    // Archive retention (2026-11-25): rollover only ever WROTE to archiveDir —
    // no read, no delete — so a pack that stopped serving still grew forever.
    // Measured on a production node: one retired pack's archive reached 1.47 GB across 94
    // dated dirs, on a 10 GB containerd disk that was already 82% full.
    // Keep this many days of dated dirs; 0 disables pruning (previous behavior).
    archiveRetainDays: num(env.AGENT_RUNNER_ARCHIVE_RETAIN_DAYS, 14),
    // Orphan home retention (reclaim-orphaned-agent-homes): undeploy leaves
    // the whole home on disk (deliberate — workspace data is durable), so a
    // long-serving runner accumulates one home per ever-deployed agent. This
    // is the reclaim half: 0 (default) = measure orphans only; >0 = delete
    // homes of agents absent from the served set for that many days.
    orphanHomeRetainDays: num(env.AGENT_RUNNER_ORPHAN_HOME_RETAIN_DAYS, 0),
    // Platform billing (add-agent-platform-ops D2): where the runner fetches
    // per-agent LLM keys by reference — the pack gateway's internal route,
    // authenticated by the registry service credential both sides share.
    packsBaseUrl: (env.AGENT_RUNNER_PACKS_URL || env.AGENT_SERVING_PACKS_URL || "").replace(/\/+$/, ""),

    // Bot relay (add-agent-notifications D3): where a child's bot_notify call
    // is forwarded. The URL defaults to the pack gateway's own origin (the
    // same host the runner already talks to for billing keys); the TOKEN is
    // the platform's BOTS_RELAY_TOKEN value and lives in runner configuration
    // ONLY — the child's environment is scrubbed of it at spawn. No token =
    // the notify face declines structurally (matching the relay's own lazy
    // 404), never a silent drop.
    relayUrl: (env.AGENT_RUNNER_RELAY_URL || relayFromPacks(env)).replace(/\/+$/, ""),
    relayToken: env.AGENT_RUNNER_RELAY_TOKEN || "",
    // Per-agent notification rate bound (D3): token bucket, capacity per
    // minute. Per agent, so a respawned child inherits the same budget.
    notifyRatePerMin: num(env.AGENT_RUNNER_NOTIFY_RATE_PER_MIN, 6),
    // Runner-side notify audit (D5): one jsonl line per decision
    // ({agent, channel, outcome, reason, textLen} — never the text).
    notifyLogFile: env.AGENT_RUNNER_NOTIFY_LOG || path.join(env.AGENT_RUNNER_HOME || path.join(repoRoot, "runner-home"), "notify.jsonl"),
    // Matters plane (add-matter-threads D3): the facade receptions' escalation
    // egress — the facet internal route derives from the same packs base URL
    // the relay does; the open bound is a per-agent token bucket; the audit
    // line carries {agent, op, outcome, reason, len}, never the matter text.
    mattersLogFile: env.AGENT_RUNNER_MATTERS_LOG || path.join(env.AGENT_RUNNER_HOME || path.join(repoRoot, "runner-home"), "matters.jsonl"),
    mattersOpenPerMin: num(env.AGENT_RUNNER_MATTERS_OPEN_PER_MIN, 4),

    // Delegation bounds (add-agent-delegation-a2a D4): the depth at which the
    // adapter refuses chained calls, and the per-agent cap on concurrent
    // delegation-originated turns (over-cap queues, never fails).
    delegationDepthMax: num(env.AGENT_RUNNER_DELEGATION_DEPTH_MAX, 3),
    delegationMax: num(env.AGENT_RUNNER_DELEGATION_MAX, 2),

    // Per-turn metering (design D6): jsonl {agent, kind, tokens, ms, at} —
    // the settlement input for platform-ops (slice ③).
    meterFile: env.AGENT_RUNNER_METER_FILE || path.join(env.AGENT_RUNNER_HOME || path.join(repoRoot, "runner-home"), "meter.jsonl"),

    // dsh spawn knobs (mirror dsh-bridge.js).
    dshBin: env.DSH_BIN || "dsh",
    // Prefix argv for the dsh command (desktop-fleet-runner): the packaged
    // desktop ships dsh as a Node entry (<app>/node_modules/@deepseek-ai/dsh/
    // lib/bin.js) run through the bundled Node — spawnable on Windows (no
    // extensionless .bin shim) and ABI-consistent. JSON string array in env;
    // empty default keeps cloud argv byte-identical.
    dshBinArgs: parseStringArray(env.DSH_BIN_ARGS),
    dshProfile: env.DSH_PROFILE || "platform",
    cwd: env.AGENT_RUNNER_CWD || repoRoot,

    // Harness adapters (add-harness-adapter D5): the ACP command allowlist —
    // harness name → [command, ...args] as JSON. A descriptor may only NAME a
    // harness from this map; commands are runner-side configuration because
    // descriptors arrive from the registry (untrusted). Absent = dsh only,
    // the legacy shape. Malformed JSON refuses the boot (a silently empty
    // allowlist would fail every ACP deploy late).
    acpCommands: parseAcpCommands(env.AGENT_RUNNER_ACP_COMMANDS),
    // Credentials for ACP harnesses (name → value JSON): claude-code-acp reads
    // ANTHROPIC_API_KEY from its environment (the Claude Agent SDK does the
    // reading — verified against the package's dist, 2026-10-14), so ACP
    // spawns get these injected on top of the scrubbed child env. Runner-side
    // configuration, same discipline as the relay token; per-agent ACP billing
    // keys are future work (recorded in the change design).
    acpEnv: parseAcpEnv(env.AGENT_RUNNER_ACP_ENV),

    // Per-agent listener port pool (the registry proxy maps /agent/{path} onto
    // the registered origin — one agent per origin, upstream #1734).
    portBase: num(env.AGENT_RUNNER_PORT_BASE, 8791),
    portSpan: num(env.AGENT_RUNNER_PORT_SPAN, 32),

    // The image's baked dsh home (Dockerfile /opt/dsh-home) — profile
    // scaffold source for each private home (node_modules shared by symlink).
    seedHome: env.AGENT_RUNNER_SEED_HOME ?? "/opt/dsh-home",

    // Fleet observability (add-fleet-event-backbone 3.1): direct-post toward
    // the Wanxing observer. Empty URL = fully inert (no spool, no timer);
    // the token is the observer's ingest credential.
    fleetUrl: (env.AGENT_RUNNER_FLEET_URL || "").replace(/\/+$/, ""),
    fleetToken: env.AGENT_RUNNER_FLEET_TOKEN || "",
    // 对外披露闸的裁决通道（add-principal-disclosure-gate D8）。
    // 两个都配齐才注入客户端；任一为空 ⇒ 不注入 ⇒ 闸门维持
    // no_verdict_client 的失败关闭，行为与打补丁前逐字节相同。
    mandateVerdictUrl: (env.MANDATE_VERDICT_URL || "").replace(/\/+$/, ""),
    mandateVerdictToken: env.MANDATE_VERDICT_TOKEN || "",
    // 目标 cell 的 owner（fix-disclosure-gate-reachability D2）：裁决按 cell 答，
    // 而网关的路由键是身份。runner 的 descriptor 今天不带部署者邮箱，所以 owner
    // 只能由部署环境点名——与 input-request 的 x-input-request-owner 同形。
    // 缺它时网关机器门回 400，而不是猜一个 cell（猜就是拿 A 的文本问 B 的策略）。
    mandateVerdictOwner: String(env.MANDATE_VERDICT_OWNER || "").trim().toLowerCase(),
    // Runner fleet bridge (add-fleet-bridge-endpoint-for-agent-runner 2.1): the
    // platform base URL the fleet MCP child calls, plus the bearer that the
    // runner-facing door authenticates. BOTH must be set or the bridge is inert
    // (no satellite host, no MCP row) — an unconfigured runner keeps behaving
    // exactly as before, which is also the rollback face.
    fleetBridgeUrl: (env.AGENT_RUNNER_FLEET_BRIDGE_URL || "").replace(/\/+$/, ""),
    fleetBridgeToken: String(env.AGENT_RUNNER_FLEET_BRIDGE_TOKEN || "").trim(),
    // Runner-hosted fleet MCP satellite RBAC (统一权限内核 v1.1): tools/call 的
    // server/tool/args + turn_token 送回平台 `/api/runner-fleet/rbac/authorize`
    // 裁决；默认开，RUNNER_FLEET_RBAC=0 可回滚到旧行为（无 RBAC 钩子）。
    fleetBridgeRbac: String(env.RUNNER_FLEET_RBAC ?? "1") !== "0",
    fleetRunnerId: env.AGENT_RUNNER_FLEET_ID || "runner-1",
    // Execution lease durability (us-wxr-lease-durability): the append-only
    // lease event log lives under the runner home so a restart rebuilds the
    // same table; the background reclaim loop arms by default (env seconds).
    executionLeaseLogPath: env.AGENT_RUNNER_EXECUTION_LEASE_LOG || path.join(env.AGENT_RUNNER_HOME || path.join(repoRoot, "runner-home"), "execution-leases.jsonl"),
    executionLeaseHeartbeatMs: num(env.AGENT_RUNNER_EXECUTION_LEASE_HEARTBEAT_MS, 30_000),
    executionLeaseReclaimMs: num(env.AGENT_RUNNER_EXECUTION_LEASE_RECLAIM_SECS, 15) * 1000,
    fleetSampleSecs: num(env.AGENT_RUNNER_FLEET_SAMPLE_SECS, 30),
    // Seat mailbox cadence (add-desktop-fleet-runner ④).
    mailboxPollSecs: num(env.AGENT_RUNNER_MAILBOX_POLL_SECS, 30),
    // Sharding (add-runner-fleet-sharding D1): unassigned entries belong to
    // the default runner. Defaulting to the runner's own fleet id keeps a
    // legacy runner (no new env) hosting everything unassigned — zero
    // migration; a new runner with a distinct fleet id hosts only entries
    // explicitly tagged with it.
    defaultRunnerId: env.AGENT_RUNNER_DEFAULT_ID || env.AGENT_RUNNER_FLEET_ID || "runner-1",

    // Billing-failure parking (add-billing-failure-parking D5): default ON —
    // a turn that fails with the LLM-failure code probes the role's pinned
    // key against the billing gate and parks it on a rejection. The env is a
    // kill-switch: any falsy spelling disables probing AND parking entirely
    // (minutes-level rollback, no image roll); park state is process-local,
    // so turning it off also frees every parked role on the next boot.
    billingParkEnabled: !["0", "false", "off", "no"].includes(String(env.AGENT_RUNNER_BILLING_PARK ?? "").trim().toLowerCase()),
    // Re-probe cadence for parked roles (D4): a key that passes the gate
    // again resumes the role automatically, within one cadence of the fix.
    billingReprobeSecs: num(env.AGENT_RUNNER_BILLING_REPROBE_SECS, 600),

    // ── 会话沙箱接管（execution-plane-decoupling 5.3）────────────────────────
    // 部署属性：哪些 harness 的轮次交给「一会话一沙箱」，以及沙箱长什么样。
    // 空 harnesses 名单 = 不接管任何 agent（rollback 面：清空这一项即恢复旧路径，
    // 不需要卸镜像/改代码）。沙箱镜像必须是 digest（supervisor 会拒绝 tag）。
    sessionPlane: {
      enabled: ["1", "true", "on"].includes(String(env.AGENT_RUNNER_SESSION_PLANE ?? "").trim().toLowerCase()),
      harnesses: String(env.AGENT_RUNNER_SESSION_PLANE_HARNESSES ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      image: String(env.AGENT_RUNNER_SESSION_PLANE_IMAGE ?? "").trim() || null,
      namespace: String(env.AGENT_RUNNER_SESSION_PLANE_NAMESPACE ?? "").trim() || "fd-prod",
      context: String(env.AGENT_RUNNER_SESSION_PLANE_CONTEXT ?? "").trim() || "cheap",
      kubectl: String(env.AGENT_RUNNER_SESSION_PLANE_KUBECTL ?? "").trim() || "kubectl",
      // 沙箱 NetworkPolicy 只放 gateway 进 8891：给一个 facet.io/role=gateway Pod 名，
      // HTTP 调用就 kubectl exec 进它里面发（运维机直连 Pod IP 会被拦）。
      gatewayPod: String(env.AGENT_RUNNER_SESSION_PLANE_GATEWAY ?? "").trim() || null,
      runtimeClass: String(env.AGENT_RUNNER_SESSION_PLANE_RUNTIME_CLASS ?? "").trim() || "gvisor",
      profile: String(env.AGENT_RUNNER_SESSION_PLANE_PROFILE ?? "").trim() || "small",
      // 沙箱内执行体（JSON argv，如 ["claude","-p"]）与 runner 源码挂载（ConfigMap 名）。
      // 凭证永远不在这里：走 egress-proxy 在出口注入。
      turnCmd: (() => {
        const raw = String(env.AGENT_RUNNER_SESSION_PLANE_TURN_CMD ?? "").trim();
        if (!raw) return null;
        try {
          const doc = JSON.parse(raw);
          return Array.isArray(doc) && doc.every((x) => typeof x === "string" && x) && doc.length ? doc : null;
        } catch {
          return null;
        }
      })(),
      runnerConfigMap: String(env.AGENT_RUNNER_SESSION_PLANE_RUNNER_CM ?? "").trim() || null,
      // 执行体补充环境（JSON 对象，如 {"ANTHROPIC_BASE_URL":"http://127.0.0.1:8899/llm"}）。
      // 里面**只能有占位 key**（"sk-placeholder-sandbox"），真凭证走下面的注入出口。
      turnEnv: (() => {
        const raw = String(env.AGENT_RUNNER_SESSION_PLANE_TURN_ENV ?? "").trim();
        if (!raw) return null;
        try {
          const doc = JSON.parse(raw);
          if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
          const out = Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, String(v)]));
          return Object.keys(out).length ? out : null;
        } catch {
          return null;
        }
      })(),
      // 模型出口网关的会话授信签名 key（与网关的 EGRESS_SIDECAR_GRANT_KEY 是同一把）：
      // 配了它，调度层才能给每个会话签发 grant 塞进沙箱；不配 = 网关不要求授信（仅占位阶段）。
      gatewayGrantKey: String(env.AGENT_RUNNER_SESSION_PLANE_GATEWAY_GRANT_KEY ?? "").trim() || null,
      gatewayGrantTtlMs: Number(env.AGENT_RUNNER_SESSION_PLANE_GATEWAY_GRANT_TTL_MS || 0) > 0 ? Number(env.AGENT_RUNNER_SESSION_PLANE_GATEWAY_GRANT_TTL_MS) : 24 * 3600 * 1000,
      // warm 池目标（每个 harness 的预建数）：`claude-code=2,dsh=1`，空 = 不预建。
      warm: Object.fromEntries(
        String(env.AGENT_RUNNER_SESSION_PLANE_WARM ?? "")
          .split(",")
          .map((pair) => pair.split("=").map((s) => s.trim()))
          .filter(([h, n]) => h && Number(n) > 0)
          .map(([h, n]) => [h, Number(n)]),
      ),
      // 6.1 会话事件日志落 PG（append-only 表）：给了 URL 才启用；
      // 不配 = 日志只在进程内 + 可注入 logSink（保持旧行为，rollback 就是清空 env）。
      logPgUrl: String(env.AGENT_RUNNER_SESSION_PLANE_LOG_PG_URL ?? "").trim() || null,
      logPgSchema: String(env.AGENT_RUNNER_SESSION_PLANE_LOG_PG_SCHEMA ?? "").trim() || "public",
      logPgTable: String(env.AGENT_RUNNER_SESSION_PLANE_LOG_PG_TABLE ?? "").trim() || "agent_runner_session_log",
      // 6.2 turn 边界 suspend：轮次成功后导出 workspace → 对象存储（COW 快照）→ 释放沙箱。
      suspendOnTurnEnd: ["1", "true", "on"].includes(String(env.AGENT_RUNNER_SESSION_PLANE_SUSPEND_ON_TURN_END ?? "").trim().toLowerCase()),
      // 本地 COW 临时目录（base/upper 每次重置；对象本体落对象存储）。
      workspaceStoreDir: String(env.AGENT_RUNNER_SESSION_PLANE_WORKSPACE_STORE_DIR ?? "").trim() || null,
      // 对象存储（S3 兼容 / RustFS）；不给则用本地目录对象存储（workspaceStoreDir/objects）。
      s3: {
        endpoint: String(env.AGENT_RUNNER_SESSION_PLANE_S3_ENDPOINT ?? "").trim() || null,
        bucket: String(env.AGENT_RUNNER_SESSION_PLANE_S3_BUCKET ?? "").trim() || null,
        accessKey: String(env.AGENT_RUNNER_SESSION_PLANE_S3_ACCESS_KEY ?? "").trim() || null,
        secretKey: String(env.AGENT_RUNNER_SESSION_PLANE_S3_SECRET_KEY ?? "").trim() || null,
        region: String(env.AGENT_RUNNER_SESSION_PLANE_S3_REGION ?? "").trim() || "us-east-1",
        prefix: String(env.AGENT_RUNNER_SESSION_PLANE_S3_PREFIX ?? "").trim() || "session-plane/",
      },
    },
  };
}
