// ── facet work: local task execution command family ─────────────────────────
//
// openspec: facet-work-runtime 1.2. `facet work <declare|list|show|ledger|
// pause|resume|run-now|cancel|tick|up>` is the user-facing surface of the
// kernel work route (`packages/facet-kernel/src/work.js`):
//
//   · ONE book: createWorkStore under `<FACET_ROOT || ~/.facet>/work`, same
//     space default (`local`) as the kernel driver — never a second store.
//   · ONE engine: createWorkEngine; every command builds it, runs once, closes
//     the store and exits (except `up`, the single resident timer).
//   · harness executor = createSessionHarnessExecutor + openWorkHarnessSession
//     (real ACP stdio agent through createSession + AcpHarnessAdapter). Absent
//     any resolvable ACP agent, no harness executor is registered, so the
//     engine settles `not_executed/no_executor` — never a fabricated commit.
//   · ALL errors are structured JSON on stderr: `{ok:false,error:{code,message}}`;
//     unknown subcommand / missing argument exits 2, other failures exit 1.
//
// Output is one JSON object per line for every command (machine-readable by
// default; `--json` is accepted explicitly).

import fs from "node:fs";
import path from "node:path";
import { catalogFromPacksDir } from "../../lib/capability-catalog.js";
import { applyActiveCalibrationsToCard } from "../../lib/capability-calibration.js";
import {
  resolveAssembly,
  resolveProfileAssembly,
  recordRuleDecisionForTask,
  summarizeAdmDecision,
  archiveCatalogSnapshot,
  appendTaskPlanEvent,
  summarizeTaskPlanEvent,
} from "../../lib/capability-assembly-service.js";
import { buildRuleCandidatesForTask } from "../../lib/task-plan-candidates.js";
import { createWorkEngine, createSessionHarnessExecutor, createToolExecutor, workError } from "../../packages/facet-kernel/src/work.js";
import { readExecutionPlanRecord } from "../../lib/execution-plan-store.js";
import { materializePlanToWork, planCardWorkId, planMergeWorkId } from "../../server/execution-plan-work.js";
import { createWorkStore } from "../../packages/facet-kernel/src/work-store.js";
import {
  gitDeliveryConfig,
  prepareGitDeliveryWorkspace,
  wrapSessionForGitDelivery,
} from "../../lib/facet-work-git-delivery.js";
import { createStewardDutyExecutor, STEWARD_DUTY_CAPABILITY } from "./work-duty-executor.mjs";
import {
  defaultPacksDir,
  loadProfileRef,
  profileGrantsFromFlags,
  resolvePacksDir,
  resolvePermissionFlags,
} from "./capability-commands.mjs";
import {
  detectWorkHarnessAvailability,
  openWorkHarnessSession,
  parseWorkAcpSpec,
  resolveWorkRoot,
  resolveWorkSpace,
  resolveWorkSpaces,
} from "./work-session.mjs";

export const WORK_USAGE = [
  "usage: facet work <declare|import-plan|list|show|ledger|task-plan-events|nodes|domain|pause|resume|run-now|cancel|tick|up|audit> [options]",
  "",
  "  declare --card <path|json> [--now <iso|ms>]",
  "          [--goal <text>] [--role <r>] [--require <id,id>] [--max-tokens N]",
  "          [--max-optional N] [--allow-permission <a,b>] [--allow-all-permissions]",
  "          [--principal <kind:id> --rbac-policies <file>] [--packs-dir <dir>]",
  "          | --profile <file|id> [--role <r>] [--profiles-dir <dir>]",
  "          (same permission/packs flags)",
  "          (--goal assembles a capability-set/1 snapshot from the catalog;",
  "           --profile resolves a capability-profile/1 role into its snapshot;",
  "           a card that already carries capabilitySet is refused.)",
  "  import-plan --id <planId> [--at-delay-ms N] [--deadline-seconds N] [--harness <name>] [--workspace <dir>]",
  "          (execution-plan/1 → run cards: needs edges keep the wave order,",
  "           one-shot due at now+delay, later waves released once upstream commits;",
  "           --space defaults to plan:<planId>, pin --space to land elsewhere)",
  "  list",
  "  show <id>",
  "  ledger [--task <id>]",
  "  task-plan-events [--task <id>] --out <file.jsonl>",
  "  nodes [--now <iso|ms>] [--prune-stale] [--retire <nodeId>] [--dry-run]",
  "  pause <id>",
  "  resume <id> [--now <iso|ms>]",
  "  cancel <id> [--now <iso|ms>]",
  "  run-now <id> [--now <iso|ms>]",
  "  tick --once [--now <iso|ms>] [--slots N] [--space <a,b>]",
  "  up [--interval-ms N] [--slots N] [--space <a,b>] [--tick-timeout-ms N]",
  "          (a resident worker whose tick never returns would stop serving the",
  "           lane forever: past --tick-timeout-ms it logs tick_timeout and exits",
  "           1 so the supervisor restarts it; env FACET_WORK_TICK_TIMEOUT_MS,",
  "           0 disables; default 45 min = above the 30-minute card deadline)",
  "          (--space accepts a lane LIST for tick/up/audit: one worker per",
  "           product line, several lanes, so no lane is left unserved)",
  "  audit [--space <a,b>] [--now <iso|ms>]",
  "          (lane health: pending / due / dead-window / failed per space,",
  "           which lanes a live node actually serves, and the problems:",
  "           pending_without_window, stale_working, unserved_space. Exit 1 when not ok.)",
  "  domain list",
  "  domain show <id>",
  "  domain set --id <id> [--title <text>] [--description <text>] [--paths <a,b>]",
  "          [--mode owner|pool|overflow] [--owner <nodeId|none>] [--members <a,b>]",
  "          [--overflow-after-ms N] [--reason <text>] [--by <who>]",
  "          (virtual domain seat: module path globs + mutable machine assignment in the shared ledger)",
  "  domain assign <id> [--owner <nodeId|none>] [--members <a,b>] [--mode <mode>]",
  "          [--overflow-after-ms N] [--reason <text>] [--by <who>]",
  "          (change only the current binding; takes effect on the next claim, no node restart/card rewrite)",
  "  domain remove <id>",
  "  domain resolve <path>",
  "          (which declared domains own a repo-relative path)",
  "",
  "common options: --root <dir> --space <name> --holder <id> --harness <name>",
  "                --cwd <abs dir> --json",
  "fleet options:  --store <postgres://user@host:5432/db>   shared work ledger",
  "                --node <node-id>                         run as this fleet node",
  "                --capabilities <a,b>                     what this node offers",
  "                --projects '<json id→path>'              projects hosted here (env FACET_WORK_PROJECTS)",
  "node width:     --slots <n>                             due cards one tick runs at once on this node",
  "                                                        (env FACET_WORK_SLOTS; default 1 = strictly serial)",
  "acceptance:     default ON — a harness card must carry one artifact assertion",
  "                --no-strict-acceptance                   turn the gate off (env FACET_WORK_STRICT_ACCEPTANCE=0)",
  "                --acceptance-exempt-spaces <a,b>         exempt lanes from the gate",
  "                                                        (env FACET_WORK_STRICT_ACCEPTANCE_EXEMPT_SPACES)",
  "                --strict-acceptance                      force the gate on (env FACET_WORK_STRICT_ACCEPTANCE=1)",
  "                --artifact-acceptance-spaces <a,b>       lanes where a harness card must assert a real file",
  "                                                        (artifact-exists/file-contains; default content; empty = off)",
  "                                                        (env FACET_WORK_ARTIFACT_ACCEPTANCE_SPACES)",
  "                --node-profile '<json>'                  node hardware/os profile (env FACET_WORK_NODE_PROFILE)",
  "                                                         e.g. '{\"cpu\":8,\"mem\":16,\"disk\":200,\"gpu\":1,\"os\":\"linux\"}'",
  "tool executor:  --tool-endpoint <url>                     JSON-RPC tools/call endpoint (env FACET_WORK_TOOL_ENDPOINT)",
  "                --tool-name <tool>                       MCP tool called for tool cards (env FACET_WORK_TOOL_NAME; default crawl_run_task)",
  "                --tool-capabilities <a,b>                capabilities this tool executor advertises (env FACET_WORK_TOOL_CAPABILITIES)",
].join("\n");

const BOOLEAN_FLAGS = new Set(["json", "once", "help", "allow-all-permissions", "strict-acceptance", "no-strict-acceptance", "prune-stale", "dry-run"]);

function parseWorkArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (typeof token === "string" && token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq >= 0) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
        continue;
      }
      const name = token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = true;
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || (typeof next === "string" && next.startsWith("--"))) {
        flags[name] = true;
      } else {
        flags[name] = next;
        i += 1;
      }
      continue;
    }
    positional.push(token);
  }
  return { flags, positional };
}

function usageError(message) {
  return Object.assign(new Error(message), { code: "USAGE", exitCode: 2 });
}

function positiveMs(value, fallback) {
  if (value === undefined || value === null || value === true || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  return Math.floor(n);
}

/**
 * Milliseconds where 0 is meaningful ("off"), unlike positiveMs. Anything
 * unparseable or negative returns NaN so the CLI can refuse it.
 */
function nonNegativeMs(value, fallback) {
  if (value === undefined || value === null || value === true || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return Math.floor(n);
}

/**
 * Resident worker watchdog default. Must sit ABOVE the widest legitimate tick
 * (plan cards default to a 30-minute deadline, and one tick waits for its whole
 * slot batch), otherwise the watchdog would kill healthy long work. */
const DEFAULT_TICK_TIMEOUT_MS = 45 * 60 * 1000;

/**
 * Watchdog around one resident tick. A tick that never returns is the failure
 * mode that hurts most in a fleet: the node keeps heartbeating (so the lane
 * looks served) while no new card can ever start, because `up` only begins the
 * next tick after the previous one settled — and SIGTERM cannot even land,
 * since shutdown waits for that same in-flight tick. Past the timeout we log a
 * machine-readable `tick_timeout` (sync write, so it survives the exit) and
 * exit non-zero: the supervisor restarts the worker and the tick lease simply
 * expires into the kernel's stale-lease recovery. `tickTimeoutMs: 0` disables
 * the watchdog for genuinely long cards.
 */
export function startTickWatchdog({ tickTimeoutMs, trigger, pid, log, exit, now = () => Date.now() }) {
  if (!(Number.isFinite(tickTimeoutMs) && tickTimeoutMs > 0)) {
    return { cancel() {}, timeoutMs: 0 };
  }
  const handle = setTimeout(() => {
    log(JSON.stringify({
      event: "tick_timeout",
      trigger,
      timeoutMs: tickTimeoutMs,
      pid,
      at: new Date(now()).toISOString(),
      message: `tick 超过 ${tickTimeoutMs}ms 未返回：常驻 worker 已停止服务该 lane 的后续计划`,
    }));
    exit(1);
  }, tickTimeoutMs);
  if (typeof handle.unref === "function") handle.unref();
  return {
    timeoutMs: tickTimeoutMs,
    cancel() { clearTimeout(handle); },
  };
}

function parseNowFlag(value) {
  if (typeof value === "boolean") throw Object.assign(new Error("--now needs an ISO instant or epoch milliseconds"), { code: "INVALID_TIME" });
  const text = String(value ?? "").trim();
  if (!text) throw Object.assign(new Error("--now needs an ISO instant or epoch milliseconds"), { code: "INVALID_TIME" });
  if (/^\d+$/.test(text)) return Number(text);
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw Object.assign(new Error(`--now is not a valid instant: ${text}`), { code: "INVALID_TIME" });
  return ms;
}

function resolveNow(flags, deps = {}) {
  if (flags.now !== undefined) return parseNowFlag(flags.now);
  if (typeof deps.now === "function") return deps.now();
  if (typeof deps.now === "number" && Number.isFinite(deps.now)) return deps.now;
  return Date.now();
}

function out(deps) {
  return deps.log ?? ((line) => console.log(line));
}

function errOut(deps) {
  return deps.logError ?? deps.log ?? ((line) => console.error(line));
}

function emit(deps, payload) {
  out(deps)(JSON.stringify(payload));
  return payload;
}

function strFlag(flags, name) {
  const value = flags[name];
  return typeof value === "string" && value ? value : null;
}

function nonEmptyEnv(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readCardArg(raw) {
  if (typeof raw !== "string" || !raw.trim()) throw usageError("declare needs --card <path|json>");
  const text = fs.existsSync(raw) ? fs.readFileSync(raw, "utf8") : raw;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw Object.assign(new Error(`card is not valid JSON: ${err?.message || err}`), { code: "INVALID_CARD" });
  }
}

function parseCapabilityList(raw) {
  if (raw === undefined || raw === null || raw === true || raw === "") return [];
  const text = Array.isArray(raw) ? raw.join(",") : String(raw);
  return [...new Set(text.split(",").map((item) => item.trim()).filter(Boolean))].sort();
}

// Projects this node hosts: a JSON object `{"<project id>": "<workspace path>"}`
// (flag --projects or env FACET_WORK_PROJECTS). Ids are advertised in the
// heartbeat; the path is the harness session cwd when a card requires that
// project. Fail closed: malformed input is a usage error, never a silent {}.
function parseProjectMap(raw) {
  if (raw === undefined || raw === null || raw === true || raw === "") return {};
  const text = String(raw).trim();
  if (!text) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw usageError(`--projects / FACET_WORK_PROJECTS must be a JSON object of project id → workspace path: ${err?.message || err}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw usageError("--projects / FACET_WORK_PROJECTS must be a JSON object of project id → workspace path");
  }
  const out = {};
  for (const [rawId, rawDir] of Object.entries(parsed)) {
    const id = String(rawId ?? "").trim();
    if (!id || typeof rawDir !== "string" || !rawDir.trim()) throw usageError(`project '${rawId}' needs a non-empty workspace path string`);
    out[id] = rawDir.trim();
  }
  return out;
}

// Node hardware/os profile reported on this node's heartbeat: a JSON object
// `{"cpu":8,"mem":16,"disk":200,"gpu":1,"os":"linux"}` (flag --node-profile or
// env FACET_WORK_NODE_PROFILE). Absent → the engine detects cpu/mem/disk/os of
// this host and defaults gpu to 0. Malformed JSON / non-object fails closed.
function parseNodeProfileJson(raw) {
  if (raw === undefined || raw === null || raw === true || raw === "") return null;
  if (typeof raw === "object" && !Array.isArray(raw)) return raw;
  const text = String(raw).trim();
  if (!text) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw usageError(`--node-profile / FACET_WORK_NODE_PROFILE must be a JSON object of node profile fields: ${err?.message || err}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw usageError("--node-profile / FACET_WORK_NODE_PROFILE must be a JSON object of node profile fields");
  }
  return parsed;
}

async function buildContext({ flags, deps = {}, multiSpace = false } = {}) {
  const env = deps.env ?? process.env;
  const explicitRoot = Boolean(strFlag(flags, "root") || (typeof env.FACET_ROOT === "string" && env.FACET_ROOT.trim()));
  const root = resolveWorkRoot({ root: strFlag(flags, "root"), env, home: deps.home });
  const spaces = resolveWorkSpaces({ space: strFlag(flags, "space"), env });
  if (!multiSpace && spaces.length > 1) {
    throw usageError(`--space takes one lane here, got '${spaces.join(",")}': only tick/up/audit fan out over several lanes`);
  }
  const space = spaces[0] ?? resolveWorkSpace({ space: null, env });
  // Fleet mode: --node turns this process into a named work node (holder = node
  // id, per-node tick lease, heartbeat, capability-filtered claims). Without
  // it behaviour is exactly the local single-host engine.
  const node = strFlag(flags, "node") ?? (typeof env.FACET_WORK_NODE === "string" && env.FACET_WORK_NODE ? env.FACET_WORK_NODE : null);
  const capabilities = parseCapabilityList(flags.capabilities ?? env.FACET_WORK_CAPABILITIES);
  const projects = parseProjectMap(flags.projects ?? env.FACET_WORK_PROJECTS);
  const profile = parseNodeProfileJson(flags["node-profile"] ?? env.FACET_WORK_NODE_PROFILE);
  // Harness name advertised on this node's heartbeat: FACET_WORK_ACP_SPEC's
  // `harness` is the concrete runner name (`doubao-cdp`, `marvis-cdp` …); the
  // --harness flag is the fallback when no ACP spec is set. A malformed spec
  // is reported by detectWorkHarnessAvailability below, not here.
  let specHarness = null;
  try {
    specHarness = parseWorkAcpSpec(env.FACET_WORK_ACP_SPEC)?.harness ?? null;
  } catch {
    specHarness = null;
  }
  const harness = specHarness ?? strFlag(flags, "harness");
  const holder = strFlag(flags, "holder") ?? node ?? `work-cli:${process.pid}`;
  const storeUrl = strFlag(flags, "store")
    ?? (typeof env.FACET_WORK_STORE_URL === "string" && env.FACET_WORK_STORE_URL ? env.FACET_WORK_STORE_URL : null);
  // Postgres only for the canonical work book: without a URL `auto` fails
  // closed with PG_URL_REQUIRED. Only an explicitly rooted isolated book (tests
  // / temp roots) may opt into a local backend via FACET_WORK_STORE_BACKEND.
  const backend = storeUrl
    ? "postgres"
    : explicitRoot && typeof env.FACET_WORK_STORE_BACKEND === "string" && env.FACET_WORK_STORE_BACKEND
      ? env.FACET_WORK_STORE_BACKEND
      : "auto";
  const store = createWorkStore({ dir: path.join(root, "work"), backend, url: storeUrl });
  // `--cwd` is a CLI convenience (relative allowed); resolve once at the
  // boundary so the ACP session (which requires an absolute cwd) sees an
  // absolute path. Card input.cwd is NOT resolved here — a relative card cwd
  // is an explicit contract error surfaced by openWorkHarnessSession.
  const rawCliCwd = strFlag(flags, "cwd");
  const cliCwd = rawCliCwd ? path.resolve(rawCliCwd) : null;
  const cwd = cliCwd ?? (deps.cwd ?? process.cwd());

  const executors = Array.isArray(deps.executors) ? [...deps.executors] : [];
  let availability = deps.harnessAvailability ?? null;
  if (!Array.isArray(deps.executors)) {
    if (!availability) {
      availability = await detectWorkHarnessAvailability({
        env,
        cwd,
        harness: strFlag(flags, "harness"),
        config: deps.harnessConfig ?? null,
      });
    }
    if (availability?.available) {
const openSession = deps.openSession ?? (async (task, meta = {}) => {
        // A task that requires a project runs in THAT project's workspace on
        // this node; card input.cwd (explicit, absolute) still wins inside
        // openWorkHarnessSession, and a card with no project keeps --cwd.
        const project = typeof task?.card?.requires?.project === "string" ? task.card.requires.project : null;
        const projectCwd = project && Object.hasOwn(projects, project) ? projects[project] : null;
        const gitDelivery = gitDeliveryConfig(env);
        const deliveryCwd = projectCwd ?? (project ? null : (cliCwd ?? cwd));
        const deliveryEnabled = gitDelivery.enabled
          && task?.card?.input?.gitDelivery !== false
          && Boolean(deliveryCwd);
        let preparedBaseSha = null;
        if (deliveryEnabled) {
          const prepared = prepareGitDeliveryWorkspace({ cwd: deliveryCwd, env, config: gitDelivery });
          if (!prepared.ok) {
            throw workError(
              "WORK_GIT_DELIVERY_FAILED",
              `project '${project ?? "(local)"}' git delivery preparation failed: ${prepared.code ?? "GIT_DELIVERY_FAILED"}${prepared.error ? `: ${prepared.error}` : ""}`,
            );
          }
          preparedBaseSha = prepared.baseSha ?? null;
        }
        const opened = await openWorkHarnessSession(task, {
          env,
          cliHarness: strFlag(flags, "harness"),
          cliCwd: projectCwd ?? cliCwd,
          cwd,
          config: deps.harnessConfig ?? null,
          acp: deps.acp ?? null,
          attempt: meta?.attempt ?? 1,
          workStore: store,
          workSpace: space,
          workNode: node ?? null,
          workSurface: "facet.work",
          ...(deps.harnessLayerStore ? { harnessLayerStore: deps.harnessLayerStore } : {}),
        });
        if (!deliveryEnabled) return opened;
        return wrapSessionForGitDelivery({
          opened,
          cwd: deliveryCwd,
          taskId: task?.id ?? task?.card?.id ?? "task",
          nodeId: node ?? holder,
          env,
          config: gitDelivery,
          baseSha: preparedBaseSha,
        });
      });
      // The duty executor owns the steward-duty capability; a generic harness
      // executor must never advertise it, or name-ascending registry match
      // ("harness" < "steward-duty") steals duty cards on a node started with
      // `--capabilities steward-duty`.
      const genericCapabilities = capabilities.filter((cap) => cap !== STEWARD_DUTY_CAPABILITY);
      executors.push(createSessionHarnessExecutor({ name: "harness", capabilities: genericCapabilities, openSession }));
      // The duty executor sits BESIDE the plain one and ships by default:
      // a card requiring capabilities=["steward-duty"] only matches this one,
      // while a plain card (no capability requirement) matches both and keeps
      // landing on "harness" (registry order is name-ascending). It reuses the
      // same openWorkHarnessSession factory — no second ACP client.
      executors.push(createStewardDutyExecutor({
        openSession: deps.dutyOpenSession ?? null,
        env,
        cwd,
        packTools: deps.acp ?? null,
        acp: deps.acp ?? null,
        config: deps.harnessConfig ?? null,
        home: deps.home ?? null,
        workStore: store,
        workSpace: space,
        workNode: node ?? null,
        workSurface: "facet.duty",
      }));
    }
    // Deterministic tool executor (kernel createToolExecutor): one JSON-RPC
    // `tools/call` POST per execution, no ACP session. Registered whenever an
    // endpoint is given — even with no ACP harness on this host — because a
    // card with requires.kinds=["tool"] + capability (e.g. crawl-run) must
    // only ever match this executor and never fall back to an LLM session.
    // Absent FACET_WORK_TOOL_ENDPOINT/--tool-endpoint nothing is registered
    // and tool cards settle not_executed/no_executor, as before.
    const toolEndpoint = strFlag(flags, "tool-endpoint") ?? nonEmptyEnv(env.FACET_WORK_TOOL_ENDPOINT);
    if (toolEndpoint) {
      if (!/^https?:\/\//i.test(toolEndpoint)) {
        throw usageError(`--tool-endpoint / FACET_WORK_TOOL_ENDPOINT must be an http(s) URL: ${toolEndpoint}`);
      }
      const toolTimeoutMs = positiveMs(flags["tool-timeout-ms"] ?? env.FACET_WORK_TOOL_TIMEOUT_MS, 30_000);
      if (!Number.isFinite(toolTimeoutMs)) throw usageError("--tool-timeout-ms must be a positive number");
      const toolToken = strFlag(flags, "tool-token") ?? nonEmptyEnv(env.FACET_WORK_TOOL_TOKEN);
      executors.push(createToolExecutor({
        name: strFlag(flags, "tool-executor") ?? nonEmptyEnv(env.FACET_WORK_TOOL_EXECUTOR) ?? "tool",
        capabilities: parseCapabilityList(flags["tool-capabilities"] ?? env.FACET_WORK_TOOL_CAPABILITIES),
        endpoint: toolEndpoint,
        toolName: strFlag(flags, "tool-name") ?? nonEmptyEnv(env.FACET_WORK_TOOL_NAME) ?? "crawl_run_task",
        timeoutMs: toolTimeoutMs,
        headers: toolToken ? { authorization: `Bearer ${toolToken}` } : {},
      }));
    }
  }

  const tickTtlMs = positiveMs(flags["tick-ttl-ms"] ?? env.FACET_WORK_TICK_TTL_MS, 60_000);
  const taskTtlMs = positiveMs(flags["task-ttl-ms"] ?? env.FACET_WORK_TASK_TTL_MS, 300_000);
  if (!Number.isFinite(tickTtlMs)) throw usageError("--tick-ttl-ms must be a positive number");
  if (!Number.isFinite(taskTtlMs)) throw usageError("--task-ttl-ms must be a positive number");
  const nodeStaleMs = flags["node-stale-ms"] === undefined ? null : positiveMs(flags["node-stale-ms"], null);
  if (flags["node-stale-ms"] !== undefined && (!Number.isFinite(nodeStaleMs) || nodeStaleMs == null)) {
    throw usageError("--node-stale-ms must be a positive number");
  }

  // Acceptance strictness is ON by default (the kernel default): a harness card
  // must carry an objective assertion. Escape hatches, in increasing width:
  //   --no-strict-acceptance / FACET_WORK_STRICT_ACCEPTANCE=0   turn it off
  //   --acceptance-exempt-spaces a,b                           exempt lanes
  //     (env FACET_WORK_STRICT_ACCEPTANCE_EXEMPT_SPACES)
  //   --strict-acceptance                                       force it on
  //     (env FACET_WORK_STRICT_ACCEPTANCE=1) even where an exempt list says otherwise
  const truthy = (v) => ["1", "true", "yes", "on"].includes(String(v ?? "").trim().toLowerCase());
  const falsy = (v) => ["0", "false", "no", "off"].includes(String(v ?? "").trim().toLowerCase());
  const rawStrict = flags["strict-acceptance"] === true
    ? "1"
    : flags["no-strict-acceptance"] === true
      ? "0"
      : (flags["strict-acceptance"] !== undefined ? flags["strict-acceptance"] : env.FACET_WORK_STRICT_ACCEPTANCE);
  const strictAcceptance = rawStrict === undefined || rawStrict === null || rawStrict === ""
    ? true
    : truthy(rawStrict) && !falsy(rawStrict);
  const strictAcceptanceExemptSpaces = String(flags["acceptance-exempt-spaces"] ?? env.FACET_WORK_STRICT_ACCEPTANCE_EXEMPT_SPACES ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  // Artifact-level tier: these spaces accept a harness card ONLY when it
  // asserts on a real deliverable (artifact-exists / file-contains). Default
  // ["content"]; `--artifact-acceptance-spaces ""` or
  // FACET_WORK_ARTIFACT_ACCEPTANCE_SPACES= (empty) turns the tier off.
  const artifactSpacesSource = flags["artifact-acceptance-spaces"] !== undefined
    ? flags["artifact-acceptance-spaces"]
    : env.FACET_WORK_ARTIFACT_ACCEPTANCE_SPACES !== undefined ? env.FACET_WORK_ARTIFACT_ACCEPTANCE_SPACES : "content";
  const strictAcceptanceArtifactSpaces = String(artifactSpacesSource ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

  let engine;
  try {
    engine = createWorkEngine({ store, space, spaces, holder, node, capabilities, projects, profile, harness, executors, tickTtlMs, taskTtlMs, nodeStaleMs, strictAcceptance, strictAcceptanceExemptSpaces, strictAcceptanceArtifactSpaces });
  } catch (err) {
    try { store.close(); } catch { /* keep the original error */ }
    throw err;
  }
  return { engine, store, root, space, spaces, holder, node, capabilities, projects, profile: engine.profile, cwd, env, backend: store.backend ?? null, storeUrl, availability };
}

/**
 * The instant a tick runs on: an explicit `--now` wins; otherwise a shared
 * ledger's own clock (`store.ledgerNow()` = DB now()) is authoritative, so a
 * node with a skewed local clock still sees the same due windows as everyone.
 */
function resolveTickNow(flags, deps, ctx) {
  if (flags.now !== undefined) return parseNowFlag(flags.now);
  if (typeof ctx.store?.ledgerNow === "function") return ctx.store.ledgerNow();
  return resolveNow(flags, deps);
}

/**
 * This node's in-tick concurrency (`--slots`, `FACET_WORK_SLOTS`). Absent means
 * 1 — one card at a time, the historical behaviour. A tick still holds the
 * node's single tick lease; slots only widen how many due cards that one tick
 * runs at once, and cards sharing a `workbench` still serialize on the task
 * lease.
 */
function resolveSlots(flags, deps) {
  const env = deps.env ?? process.env;
  const raw = flags.slots ?? env.FACET_WORK_SLOTS;
  if (raw === undefined || raw === null || raw === "") return 1;
  const slots = Number(raw);
  if (!Number.isFinite(slots) || slots <= 0) throw usageError("--slots must be a positive integer");
  return Math.floor(slots);
}

async function cmdDeclare({ flags, deps = {} }) {
  let card = readCardArg(typeof flags.card === "string" ? flags.card : null);
  const hasGoalFlag = flags.goal !== undefined;
  const hasProfileFlag = flags.profile !== undefined;
  if (hasGoalFlag && hasProfileFlag) throw usageError("--goal and --profile are mutually exclusive — pass one");
  const assembled = hasProfileFlag ? assembleProfileCapabilityFromFlags(flags, deps) : assembleCapabilityFromFlags(flags, deps);
  if (assembled) {
    if (card && typeof card === "object" && card.capabilitySet !== undefined) {
      throw usageError(`card already carries capabilitySet and ${hasProfileFlag ? "--profile was" : "--goal was"} given — refusing to overwrite the snapshot`);
    }
    card.capabilitySet = assembled.capabilitySet;
  }
  const now = resolveNow(flags, deps);
  const ctx = await buildContext({ flags, deps });
  try {
    // Verification-system calibrations (capability-revisions/1 applied
    // acceptanceGuide records) are consumed by every newly declared card:
    // attached as card.verificationCalibrations and appended to llm-judged
    // rubrics. No registered calibration → card unchanged.
    const calibrated = applyActiveCalibrationsToCard(card, {
      root: ctx.root,
      env: deps.env ?? process.env,
      home: deps.home ?? null,
    });
    card = calibrated.card;
    // Relative artifact targets are resolved against the workspace the run
    // reports. A card that names no `input.cwd` inherits whatever the worker
    // was started with — so a correct deliverable can land in the repo the
    // prompt names and still be judged missing (measured 2026-12-31: three
    // content-ops cards failed on files that existed). Say it at declare time.
    const warnings = relativeArtifactTargetsWithoutCwd(card);
    const task = ctx.engine.declare(card, { now });
    // ADM decision record: every rule-assembled card leaves one adm-decision/1
    // row (idempotent by taskId+snapshot+registry). Recording is best-effort:
    // a failed write is surfaced as admDecision.error and never rolls back the
    // declared task.
    let admDecision = null;
    if (assembled?.capabilitySet && assembled?.registry) {
      try {
        if (Array.isArray(assembled.atoms)) {
          archiveCatalogSnapshot({ store: ctx.store, atoms: assembled.atoms, now });
        }
        const recorded = recordRuleDecisionForTask({
          store: ctx.store,
          taskId: task.id,
          snapshot: assembled.capabilitySet,
          registry: assembled.registry,
          env: deps.env ?? process.env,
          now,
          domain: "coding",
          adm: assembled.adm ?? null,
        });
        admDecision = summarizeAdmDecision(recorded);
      } catch (err) {
        admDecision = { error: String(err?.message ?? err) };
      }
    }
    // task_plan_event/1 decision snapshot: same best-effort discipline as the
    // ADM record — decision-time only, never blocks task declaration.
    let taskPlanEvent = null;
    if (assembled?.capabilitySet && assembled?.registry) {
      try {
        const candidates = buildRuleCandidatesForTask({
          goal: assembled.capabilitySet.goal,
          atoms: assembled.atoms,
          taskId: task.id,
          capabilitySet: assembled.capabilitySet,
        });
        const planRecorded = appendTaskPlanEvent({
          store: ctx.store,
          taskId: task.id,
          capabilitySet: assembled.capabilitySet,
          registry: assembled.registry,
          source: "facet.work",
          domain: typeof card?.domain === "string" && card.domain.trim() ? card.domain : "coding",
          now,
          splitGroup: `task:${task.id}`,
          ...(candidates ? { candidates } : {}),
        });
        taskPlanEvent = summarizeTaskPlanEvent(planRecorded);
      } catch (err) {
        taskPlanEvent = { error: String(err?.message ?? err) };
      }
    }
    emit(deps, {
      ok: true,
      root: ctx.root,
      space: ctx.space,
      backend: ctx.backend,
      task,
      ...(assembled
        ? {
            capabilitySet: {
              digest: assembled.capabilitySet.digest,
              goal: assembled.capabilitySet.goal,
              packsDir: assembled.packsDir,
              packs: assembled.packs,
              ...(assembled.registry ? { registryDigest: assembled.registry.digest } : {}),
            },
            ...(assembled.profile ? { profile: assembled.profile } : {}),
            ...(assembled.permissionDecisions ? { permissionDecisions: assembled.permissionDecisions } : {}),
          }
        : {}),
      ...(admDecision ? { admDecision } : {}),
      ...(taskPlanEvent ? { taskPlanEvent } : {}),
      ...(calibrated.applied.length ? { verificationCalibrations: calibrated.applied } : {}),
      ...(warnings.length ? { warnings } : {}),
    });
    return 0;
  } finally {
    ctx.store.close();
  }
}

/**
 * Relative `artifact-exists` / `file-contains` targets without a declared
 * `input.cwd`: the acceptance root is then the workspace the run happens to
 * report, i.e. the worker's cwd. Nothing is wrong with the card on its face —
 * which is exactly why it has to be said out loud instead of discovered from a
 * green-looking `pending` row later.
 */
function relativeArtifactTargetsWithoutCwd(card) {
  const cwd = typeof card?.input?.cwd === "string" && card.input.cwd.trim() ? card.input.cwd.trim() : null;
  if (cwd) return [];
  const targets = (Array.isArray(card?.acceptance) ? card.acceptance : [])
    .filter((a) => a && (a.kind === "artifact-exists" || a.kind === "file-contains"))
    .map((a) => (typeof a.target === "string" ? a.target.trim() : ""))
    .filter((target) => target && !target.startsWith("/"));
  if (!targets.length) return [];
  return [
    `input.cwd 未声明：${targets.length} 条相对产物路径（${targets.slice(0, 3).join(", ")}${targets.length > 3 ? " …" : ""}）将按 worker 的 cwd 解析。产物若落在别处，卡会以“文件不存在”失败。`,
  ];
}

// Every declare flag that only makes sense together with `--goal`.
const AUTO_DECLARE_FLAGS = [
  "goal",
  "role",
  "require",
  "max-tokens",
  "max-optional",
  "allow-permission",
  "allow-all-permissions",
  "principal",
  "rbac-policies",
  "packs-dir",
];

function csvList(raw) {
  if (raw === undefined || raw === null || raw === true || raw === "") return [];
  const text = Array.isArray(raw) ? raw.join(",") : String(raw);
  return [...new Set(text.split(",").map((item) => item.trim()).filter(Boolean))];
}

function autoIntFlag(flags, name) {
  const raw = flags[name];
  if (raw === undefined) return undefined;
  if (raw === true) throw usageError(`--${name} needs a positive integer`);
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || Math.floor(n) !== n) throw usageError(`--${name} needs a positive integer (got '${raw}')`);
  return n;
}

/**
 * `facet work declare --goal <text>`: assemble a capability-set/1 snapshot from
 * the unified pack catalog for the card about to be declared. Returns null when
 * no auto-assembly flag was given (hand-written cards keep working unchanged).
 * Any flag that needs --goal without it is a USAGE error; resolve failures
 * (empty catalog → INVALID_CATALOG, budget → CAPABILITY_BUDGET_EXCEEDED,
 * permission → PERMISSION_DENIED, bad principal/policy → USAGE/INVALID_POLICY)
 * throw before anything is declared.
 */
function assembleCapabilityFromFlags(flags, deps = {}) {
  const goal = typeof flags.goal === "string" ? flags.goal.trim() : "";
  const anyFlag = AUTO_DECLARE_FLAGS.some((name) => flags[name] !== undefined);
  if (!goal) {
    if (flags.goal !== undefined) throw usageError("--goal needs a non-empty string");
    if (anyFlag) {
      throw usageError("--role/--require/--max-tokens/--max-optional/--allow-permission/--allow-all-permissions/--principal/--rbac-policies/--packs-dir need --goal or --profile");
    }
    return null;
  }
  if (flags.role === true) throw usageError("--role needs a value");
  if (flags["packs-dir"] === true) throw usageError("--packs-dir needs a directory");
  const packsDir = flags["packs-dir"] !== undefined ? path.resolve(String(flags["packs-dir"])) : defaultPacksDir(deps);
  if (!packsDir) {
    throw Object.assign(new Error("no packs directory found — pass --packs-dir <dir> or set FACET_PACKS_DIR"), { code: "PACKS_DIR_NOT_FOUND" });
  }
  if (!fs.existsSync(packsDir)) {
    throw Object.assign(new Error(`packs directory does not exist: ${packsDir}`), { code: "INVALID_CATALOG", details: { packsDir } });
  }
  const { atoms, skipped, packCount } = catalogFromPacksDir(packsDir);
  if (!Array.isArray(atoms) || atoms.length === 0) {
    throw Object.assign(new Error(`capability catalog is empty (packsDir=${packsDir})`), { code: "INVALID_CATALOG", details: { packsDir, skipped } });
  }
  const normalizedFlags = {
    ...flags,
    "allow-permission": csvList(flags["allow-permission"]),
  };
  const { permissions, permissionDecisions } = resolvePermissionFlags(normalizedFlags, atoms);
  const required = csvList(flags.require);
  const budget = {};
  const maxTokens = autoIntFlag(flags, "max-tokens");
  if (maxTokens !== undefined) budget.maxTokens = maxTokens;
  const maxOptional = autoIntFlag(flags, "max-optional");
  const { capabilitySet, registry, adm } = resolveAssembly({
    goal,
    role: typeof flags.role === "string" && flags.role.trim() ? flags.role.trim() : null,
    catalog: atoms,
    permissions,
    budget,
    required,
    ...(maxOptional !== undefined ? { maxOptional } : {}),
    env: deps.env ?? process.env,
  });
  return { capabilitySet, registry, adm, atoms, permissionDecisions, packsDir, packs: packCount };
}

// Flags that belong to `--goal` assembly only: a profile carries its own
// required/optional/budget, so mixing them with `--profile` is a USAGE error.
const GOAL_ONLY_WITH_PROFILE = ["require", "max-tokens", "max-optional"];

/**
 * `facet work declare --profile <file|id> [--role <id>]`: resolve one role of
 * a capability-profile/1 document into its capability-set/1 snapshot (the same
 * resolution as `facet capability profile resolve`, with permissions decided
 * by static grants and/or the RBAC decision point) and attach that snapshot to
 * the card about to be declared. A profile with a single role defaults to it;
 * multiple roles require --role explicitly.
 */
function assembleProfileCapabilityFromFlags(flags, deps = {}) {
  if (flags.profile === true) throw usageError("--profile needs a profile file path or id");
  if (flags["profiles-dir"] === true) throw usageError("--profiles-dir needs a directory");
  for (const name of GOAL_ONLY_WITH_PROFILE) {
    if (flags[name] !== undefined) throw usageError(`--${name} cannot be combined with --profile (the profile declares required/optional/budget)`);
  }
  const profileDeps = typeof flags["profiles-dir"] === "string" ? { ...deps, profilesDir: flags["profiles-dir"] } : deps;
  const { file, profile } = loadProfileRef(String(flags.profile), profileDeps);
  if (flags.role === true) throw usageError("--role needs a value");
  let roleId = typeof flags.role === "string" && flags.role.trim() ? flags.role.trim() : null;
  if (roleId == null) {
    if (profile.roles.length === 1) roleId = profile.roles[0].id;
    else throw usageError(`--profile '${profile.id}' declares ${profile.roles.length} roles (${profile.roles.map((r) => r.id).join(", ")}) — pass --role <id>`);
  } else if (!profile.roles.some((r) => r.id === roleId)) {
    throw usageError(`--role '${roleId}' is not declared in profile '${profile.id}' (roles: ${profile.roles.map((r) => r.id).join(", ")})`);
  }
  const packsDir = resolvePacksDir(flags, deps);
  const { atoms, skipped, packCount } = catalogFromPacksDir(packsDir);
  if (!Array.isArray(atoms) || atoms.length === 0) {
    throw Object.assign(new Error(`capability catalog is empty (packsDir=${packsDir})`), { code: "INVALID_CATALOG", details: { packsDir, skipped } });
  }
  const normalizedFlags = { ...flags, "allow-permission": csvList(flags["allow-permission"]) };
  const { grants, decisionsByRole, rbac } = profileGrantsFromFlags({ flags: normalizedFlags, profile, onlyRole: roleId });
  const resolved = resolveProfileAssembly({ profile, catalog: atoms, grants, onlyRole: roleId, env: deps.env ?? process.env });
  const entry = resolved.roles[0];
  return {
    capabilitySet: entry.snapshot,
    registry: resolved.registry,
    adm: entry.adm ?? null,
    atoms,
    permissionDecisions: rbac ? decisionsByRole[roleId] ?? [] : null,
    profile: {
      file,
      id: profile.id,
      role: roleId,
      requestedPermissions: entry.requestedPermissions,
      grantedPermissions: entry.grantedPermissions,
    },
    packsDir,
    packs: packCount,
  };
}

/**
 * `facet work import-plan --id <planId>`: execution-plan/1 → run cards.
 *
 * The plan already knows its waves (card `needs` + `planSchedule`); the work
 * kernel already knows how to hold cards back until upstream commits and how to
 * run N of them at once (`tick --slots`). This command is the seam: it compiles
 * one plan record into cards in ONE space, so a content/video plan never has to
 * be squeezed into the code-change ledger just to get ordering.
 */
export const DEFAULT_WORK_IMPORT_SPACE = "content";

/**
 * Materialize a saved execution-plan record into work cards. Shared by
 * `facet work import-plan` and `facet plan apply --target work` so both
 * entries produce the same cards in the same space.
 *
 * Returns the emit-ready payload (without printing).
 */
export async function materializePlanRecordToWork(record, { flags = {}, deps = {}, space: spaceOverride = null } = {}) {
  const planId = record?.plan?.planId ?? null;
  if (!record || !record.plan || typeof record.plan !== "object") {
    throw Object.assign(new Error(`计划记录缺少 plan 主体：${planId ?? "(unknown)"}`), { code: "PLAN_INVALID" });
  }
  const now = resolveNow(flags, deps);
  // Space: caller pin (--space / argument) wins, then FACET_WORK_SPACE, then the
  // content lane. The engine has to be built with the same space the cards
  // declare, because `needs` gating is same-space only.
  const explicitSpace = (typeof spaceOverride === "string" && spaceOverride.trim())
    || (typeof flags.space === "string" && flags.space.trim())
    || ((deps.env ?? process.env).FACET_WORK_SPACE ?? "").trim();
  const space = explicitSpace || DEFAULT_WORK_IMPORT_SPACE;
  const ctx = await buildContext({ flags: { ...flags, space }, deps });
  try {
    const atDelayMs = flags["at-delay-ms"] === undefined ? 2_000 : Number(flags["at-delay-ms"]);
    if (!Number.isFinite(atDelayMs) || atDelayMs < 0) throw usageError("--at-delay-ms must be a non-negative number");
    const deadlineSeconds = flags["deadline-seconds"] === undefined ? 1_800 : Number(flags["deadline-seconds"]);
    if (!Number.isFinite(deadlineSeconds) || deadlineSeconds <= 0) throw usageError("--deadline-seconds must be a positive number");
    const harness = (typeof flags.harness === "string" && flags.harness.trim()) || null;
    // 工作目录：--workspace 覆盖计划自己的 workspace（旧计划没写 workspace 时也能补上）。
    // 它决定卡面 input.cwd，也就是相对产物断言按哪个目录解析。
    const workspace = typeof flags.workspace === "string" && flags.workspace.trim() ? flags.workspace.trim() : null;
    if (workspace && !(workspace.startsWith("/") || /^[A-Za-z]:[\\/]/.test(workspace))) {
      throw usageError("--workspace must be an absolute path");
    }
    const result = materializePlanToWork(record.plan, {
      engine: ctx.engine,
      space,
      now,
      atDelayMs,
      harness,
      deadlineSeconds,
      workspace,
    });
    return { root: ctx.root, backend: ctx.backend, planId: planId ?? result.planId, ...result };
  } finally {
    ctx.store.close();
  }
}

// Work kernel task state → plan observation status (derivePlanState vocabulary).
const WORK_STATE_TO_PLAN_STATUS = Object.freeze({
  pending: "queued",
  working: "running",
  committed: "done",
  failed: "failed",
  predicate_failed: "failed",
  abandoned: "blocked",
  not_executed: "blocked",
  cancelled: "cancelled",
});

/**
 * Read a plan's work cards back as plan observations so `facet plan status`
 * can report a `--target work` plan with the same state-derivation logic it
 * uses for ledger-backed plans. Read-only.
 */
export async function readPlanWorkStatus(plan, { flags = {}, deps = {}, space = null } = {}) {
  const explicitSpace = (typeof space === "string" && space.trim())
    || (typeof flags.space === "string" && flags.space.trim())
    || ((deps.env ?? process.env).FACET_WORK_SPACE ?? "").trim();
  const spaceName = explicitSpace || DEFAULT_WORK_IMPORT_SPACE;
  const ctx = await buildContext({ flags: { ...flags, space: spaceName }, deps });
  try {
    const tasks = ctx.engine.list({ space: spaceName });
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const observations = {};
    const rows = [];
    const add = (cardId, taskId) => {
      const task = byId.get(taskId) ?? null;
      const raw = task?.state ?? null;
      observations[cardId] = raw
        ? { status: WORK_STATE_TO_PLAN_STATUS[raw] ?? "queued", rawStatus: raw, taskId }
        : { status: "queued", rawStatus: null, taskId };
      if (task) {
        rows.push({
          taskId,
          cardId,
          state: raw,
          title: task.title ?? null,
          ...(task.verdict !== undefined ? { verdict: task.verdict } : {}),
          ...(task.failureClass ? { failureClass: task.failureClass } : {}),
        });
      }
    };
    for (const card of plan?.cards ?? []) add(card.id, planCardWorkId(plan.planId, card.id));
    if (plan?.merge?.mode === "auto") add("merge", planMergeWorkId(plan.planId));
    return { space: spaceName, observations, tasks: rows };
  } finally {
    ctx.store.close();
  }
}

async function cmdImportPlan({ flags, positional = [], deps = {} }) {
  const planId = (typeof flags.id === "string" && flags.id.trim()) || (typeof positional[1] === "string" ? positional[1].trim() : "");
  if (!planId) throw usageError("import-plan needs --id <planId> (see `facet plan list`)");
  const record = readExecutionPlanRecord(planId, { dir: deps.plansDir ?? null });
  if (!record) throw Object.assign(new Error(`执行计划不存在：${planId}`), { code: "PLAN_NOT_FOUND" });
  if (!record.plan || typeof record.plan !== "object") {
    throw Object.assign(new Error(`计划记录缺少 plan 主体：${planId}`), { code: "PLAN_INVALID" });
  }
  const result = await materializePlanRecordToWork(record, { flags, deps });
  emit(deps, { ok: true, ...result, planId });
  return 0;
}

async function cmdList({ flags, deps = {} }) {
  const ctx = await buildContext({ flags, deps });
  try {
    const tasks = ctx.engine.list();
    emit(deps, { ok: true, root: ctx.root, space: ctx.space, backend: ctx.backend, count: tasks.length, tasks });
    return 0;
  } finally {
    ctx.store.close();
  }
}

async function cmdShow({ flags, positional = [], deps = {} }) {
  const id = positional[1];
  if (!id) throw usageError("show requires a task id");
  const now = resolveNow(flags, deps);
  const ctx = await buildContext({ flags, deps });
  try {
    const task = ctx.engine.get(id, { now });
    if (!task) throw workError("NO_TASK", `no work task '${id}'`);
    emit(deps, { ok: true, root: ctx.root, space: ctx.space, backend: ctx.backend, task, nextRun: task.nextRun ?? task.nextAt });
    return 0;
  } finally {
    ctx.store.close();
  }
}

async function cmdLedger({ flags, positional = [], deps = {} }) {
  const taskId = strFlag(flags, "task") ?? positional[1] ?? null;
  const ctx = await buildContext({ flags, deps });
  try {
    const rows = ctx.store.listRecords("ledger", { taskId });
    emit(deps, { ok: true, root: ctx.root, space: ctx.space, backend: ctx.backend, task: taskId, count: rows.length, ledger: rows });
    return 0;
  } finally {
    ctx.store.close();
  }
}

async function cmdTaskPlanEvents({ flags, positional = [], deps = {} }) {
  const taskId = strFlag(flags, "task") ?? positional[1] ?? null;
  const outPath = strFlag(flags, "out");
  if (!outPath) throw usageError("task-plan-events requires --out <file.jsonl>");
  const ctx = await buildContext({ flags, deps });
  try {
    const rows = ctx.store.listRecords("task_plan", { taskId });
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""), "utf8");
    emit(deps, { ok: true, root: ctx.root, space: ctx.space, backend: ctx.backend, task: taskId, count: rows.length, out: outPath });
    return 0;
  } finally {
    ctx.store.close();
  }
}

async function cmdNodes({ flags, deps = {} }) {
  const ctx = await buildContext({ flags, deps });
  try {
    const now = resolveNow(flags, deps);
    const retire = strFlag(flags, "retire");
    const pruneStale = Boolean(flags["prune-stale"]);
    const dryRun = Boolean(flags["dry-run"]);
    let outcome = null;
    if (retire || pruneStale) {
      if (retire && !ctx.engine.nodes({ now }).some((n) => n.nodeId === retire)) {
        throw usageError(`no such node '${retire}'`);
      }
      outcome = ctx.engine.retireNodes({ now, nodeId: retire || null, dryRun });
    }
    const nodes = outcome ? outcome.nodes : ctx.engine.nodes({ now });
    const connection = typeof ctx.store.connection === "function" ? ctx.store.connection() : null;
    emit(deps, {
      ok: true,
      root: ctx.root,
      space: ctx.space,
      backend: ctx.backend,
      self: ctx.node,
      count: nodes.length,
      nodes,
      connection,
      ...(outcome ? { dryRun: outcome.dryRun, retired: outcome.retired, skipped: outcome.skipped } : {}),
    });
    return 0;
  } finally {
    ctx.store.close();
  }
}

function requireId(positional, sub) {
  const id = positional[1];
  if (!id) throw usageError(`${sub} requires a task id`);
  return id;
}

function parseDomainCsv(raw, flagName) {
  if (raw === undefined) return undefined;
  if (raw === true) throw usageError(`--${flagName} needs a comma-separated value (or 'none' to clear)`);
  const text = String(raw).trim();
  if (!text || text.toLowerCase() === "none") return [];
  return [...new Set(text.split(",").map((item) => item.trim()).filter(Boolean))];
}

function parseDomainAssignmentFlags(flags) {
  const changes = {};
  if (flags.owner !== undefined) {
    if (flags.owner === true) throw usageError("--owner needs a node id (or 'none' to unassign)");
    const value = String(flags.owner).trim();
    changes.ownerNode = !value || value.toLowerCase() === "none" ? null : value;
  }
  if (flags.members !== undefined) changes.memberNodes = parseDomainCsv(flags.members, "members");
  if (flags.mode !== undefined) {
    if (flags.mode === true) throw usageError("--mode needs one of owner|pool|overflow");
    changes.mode = String(flags.mode).trim();
  }
  if (flags["overflow-after-ms"] !== undefined) {
    if (flags["overflow-after-ms"] === true) throw usageError("--overflow-after-ms needs a non-negative number");
    const n = Number(flags["overflow-after-ms"]);
    if (!Number.isFinite(n) || n < 0) throw usageError("--overflow-after-ms needs a non-negative number");
    changes.overflowAfterMs = Math.floor(n);
  }
  return changes;
}

async function cmdDomain({ flags, positional = [], deps = {} }) {
  const action = positional[1] ?? "list";
  const ctx = await buildContext({ flags, deps });
  try {
    const now = resolveNow(flags, deps);
    const by = strFlag(flags, "by") ?? nonEmptyEnv(ctx.env?.USER) ?? nonEmptyEnv(ctx.env?.USERNAME) ?? null;
    const reason = strFlag(flags, "reason");
    if (action === "list") {
      const domains = ctx.engine.listDomains();
      emit(deps, { ok: true, root: ctx.root, backend: ctx.backend, count: domains.length, domains });
      return 0;
    }
    if (action === "show") {
      const id = positional[2] ?? strFlag(flags, "id");
      if (!id) throw usageError("domain show requires a domain id");
      const domain = ctx.engine.getDomain(id);
      if (!domain) throw usageError(`no work domain '${id}'`);
      emit(deps, { ok: true, root: ctx.root, backend: ctx.backend, domain });
      return 0;
    }
    if (action === "resolve") {
      const filePath = positional[2];
      if (!filePath) throw usageError("domain resolve requires a repo-relative path");
      const matches = ctx.engine.domainsForPath(filePath);
      emit(deps, {
        ok: true,
        root: ctx.root,
        backend: ctx.backend,
        path: filePath,
        count: matches.length,
        domain: matches[0] ?? null,
        domains: matches,
      });
      return 0;
    }
    if (action === "set") {
      const id = positional[2] ?? strFlag(flags, "id");
      if (!id) throw usageError("domain set requires --id <id>");
      const input = { id };
      if (flags.title !== undefined) {
        if (flags.title === true) throw usageError("--title needs a value");
        input.title = String(flags.title);
      }
      if (flags.description !== undefined) {
        if (flags.description === true) throw usageError("--description needs a value");
        input.description = String(flags.description);
      }
      if (flags.paths !== undefined) input.paths = parseDomainCsv(flags.paths, "paths");
      Object.assign(input, parseDomainAssignmentFlags(flags));
      const domain = ctx.engine.setDomain(input, { now, by, reason });
      emit(deps, { ok: true, root: ctx.root, backend: ctx.backend, domain });
      return 0;
    }
    if (action === "assign") {
      const id = positional[2] ?? strFlag(flags, "id");
      if (!id) throw usageError("domain assign requires a domain id");
      const changes = parseDomainAssignmentFlags(flags);
      if (Object.keys(changes).length === 0) {
        throw usageError("domain assign needs at least one of --owner/--members/--mode/--overflow-after-ms");
      }
      const domain = ctx.engine.assignDomain(id, changes, { now, by, reason });
      emit(deps, { ok: true, root: ctx.root, backend: ctx.backend, domain });
      return 0;
    }
    if (action === "remove") {
      const id = positional[2] ?? strFlag(flags, "id");
      if (!id) throw usageError("domain remove requires a domain id");
      const removed = ctx.engine.removeDomain(id);
      emit(deps, { ok: true, root: ctx.root, backend: ctx.backend, removed: removed.id });
      return 0;
    }
    throw usageError(`unknown domain action '${action}' (list|show|set|assign|remove|resolve)`);
  } finally {
    ctx.store.close();
  }
}

async function cmdPause({ flags, positional = [], deps = {} }) {
  const id = requireId(positional, "pause");
  const ctx = await buildContext({ flags, deps });
  try {
    const task = ctx.engine.pause(id);
    if (!task) throw workError("NO_TASK", `no work task '${id}'`);
    emit(deps, { ok: true, root: ctx.root, space: ctx.space, backend: ctx.backend, task });
    return 0;
  } finally {
    ctx.store.close();
  }
}

async function cmdResume({ flags, positional = [], deps = {} }) {
  const id = requireId(positional, "resume");
  const now = resolveNow(flags, deps);
  const ctx = await buildContext({ flags, deps });
  try {
    const task = ctx.engine.resume(id, { now });
    if (!task) throw workError("NO_TASK", `no work task '${id}'`);
    emit(deps, { ok: true, root: ctx.root, space: ctx.space, backend: ctx.backend, task });
    return 0;
  } finally {
    ctx.store.close();
  }
}

async function cmdCancel({ flags, positional = [], deps = {} }) {
  const id = requireId(positional, "cancel");
  const now = resolveNow(flags, deps);
  const ctx = await buildContext({ flags, deps });
  try {
    const task = ctx.engine.cancel(id, { now });
    if (!task) throw workError("NO_TASK", `no work task '${id}'`);
    emit(deps, { ok: true, root: ctx.root, space: ctx.space, backend: ctx.backend, task });
    return 0;
  } finally {
    ctx.store.close();
  }
}

async function cmdRunNow({ flags, positional = [], deps = {} }) {
  const id = requireId(positional, "run-now");
  const now = resolveNow(flags, deps);
  const ctx = await buildContext({ flags, deps });
  try {
    const result = await ctx.engine.runNow(id, { now });
    const task = ctx.engine.get(id, { now });
    emit(deps, { ok: true, root: ctx.root, space: ctx.space, backend: ctx.backend, ...result, task });
    return 0;
  } finally {
    ctx.store.close();
  }
}

/**
 * Lane health for the whole book. Exit code 1 when a lane reports a problem, so
 * a cron/monitor can watch for "scheduled but unrunnable" without parsing prose.
 */
async function cmdAudit({ flags, deps = {} }) {
  const ctx = await buildContext({ flags, deps, multiSpace: true });
  try {
    const now = resolveTickNow(flags, deps, ctx);
    // No explicit --space means "every lane in the book", not "lane 'local'".
    const explicit = Boolean(strFlag(flags, "space"));
    const result = ctx.engine.audit({ now, spaces: explicit ? ctx.spaces : null });
    emit(deps, { ...result, root: ctx.root, backend: ctx.backend });
    return result.ok === true ? 0 : 1;
  } finally {
    ctx.store.close();
  }
}

async function cmdTick({ flags, deps = {} }) {
  const ctx = await buildContext({ flags, deps, multiSpace: true });
  try {
    const now = resolveTickNow(flags, deps, ctx);
    const result = await ctx.engine.tick(now, { slots: resolveSlots(flags, deps) });
    // BUSY is a normal structured outcome of the tick CAS lease (another driver
    // holds it), not an exception: `ok:false, code:"BUSY"` in the payload, exit 0.
    emit(deps, { ...result, ok: result.ok === true, root: ctx.root, space: ctx.space, spaces: ctx.spaces, backend: ctx.backend });
    return 0;
  } finally {
    ctx.store.close();
  }
}

async function cmdUp({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const intervalMs = positiveMs(flags["interval-ms"] ?? env.FACET_WORK_TICK_MS, 30_000);
  if (!Number.isFinite(intervalMs)) throw usageError("--interval-ms must be a positive number");
  const ctx = await buildContext({ flags, deps, multiSpace: true });
  // A resident process exits right after `stopped`: write synchronously so the
  // event cannot be truncated by process.exit() while stdout is a pipe.
  const log = deps.log ?? ((line) => {
    try {
      fs.writeSync(1, `${line}\n`);
    } catch {
      console.log(line);
    }
  });
  // Watchdog: a resident worker only starts a new tick when the previous one
  // returned (`inflight`). If a harness turn hangs below the deadline handling,
  // the tick never returns and the whole node silently stops serving its lane —
  // the lane looks served (heartbeat) while nothing runs. Past the timeout the
  // only honest move is to log it and exit so the supervisor restarts us; the
  // tick lease simply expires and the kernel's stale-lease recovery takes over.
  const tickTimeoutMs = nonNegativeMs(flags["tick-timeout-ms"] ?? env.FACET_WORK_TICK_TIMEOUT_MS, DEFAULT_TICK_TIMEOUT_MS);
  if (!Number.isFinite(tickTimeoutMs)) throw usageError("--tick-timeout-ms must be a positive number (0 disables)");
  const exitProcess = deps.exit ?? ((code) => { process.exit(code); });
  let stopped = false;
  let timer = null;
  let inflight = null;

  const tickOnce = (trigger) => {
    if (stopped || inflight) return Promise.resolve();
    const run = (async () => {
      const watch = startTickWatchdog({ tickTimeoutMs, trigger, pid: process.pid, log, exit: exitProcess });
      try {
        const now = resolveTickNow(flags, deps, ctx);
        const result = await ctx.engine.tick(now, { slots: resolveSlots(flags, deps) });
        log(JSON.stringify({
          event: "tick",
          trigger,
          at: new Date(now).toISOString(),
          root: ctx.root,
          space: ctx.space,
          backend: ctx.backend,
          ...result,
        }));
      } catch (err) {
        log(JSON.stringify({
          event: "tick",
          trigger,
          ok: false,
          error: { code: err?.code || "TICK_ERROR", message: err?.message || String(err) },
        }));
      } finally {
        watch.cancel();
      }
    })();
    inflight = run;
    return run.finally(() => {
      if (inflight === run) inflight = null;
    });
  };

  log(JSON.stringify({ event: "up", root: ctx.root, space: ctx.space, backend: ctx.backend, holder: ctx.holder, node: ctx.node, capabilities: ctx.capabilities, profile: ctx.profile, intervalMs, tickTimeoutMs, pid: process.pid }));
  timer = setInterval(() => { void tickOnce("interval"); }, intervalMs);
  void tickOnce("boot");

  let resolveStop;
  const stopRequested = new Promise((resolve) => { resolveStop = resolve; });
  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    stopped = true; // block any further interval tick from starting
    if (timer) clearInterval(timer);
    timer = null;
    const current = inflight;
    if (current) {
      // Wait for the tick already in flight: it still owns the store and its
      // settlement must land before `stopped` is announced.
      log(JSON.stringify({ event: "stopping", signal, waitingForTick: true, pid: process.pid }));
      try { await current; } catch { /* tickOnce logs its own error */ }
    }
    try { ctx.store.close(); } catch { /* already closed */ }
    log(JSON.stringify({ event: "stopped", signal, pid: process.pid }));
    resolveStop();
  };
  process.once("SIGTERM", () => { void stop("SIGTERM"); });
  process.once("SIGINT", () => { void stop("SIGINT"); });
  await stopRequested;
  return 0;
}

function errorPayload(err) {
  const code = typeof err?.code === "string" && err.code ? err.code : "WORK_CLI_ERROR";
  return {
    ok: false,
    error: {
      code,
      message: err?.message || String(err),
      ...(err?.details && typeof err.details === "object" ? { details: err.details } : {}),
    },
  };
}

/**
 * Entry point for `facet work ...`. Returns the process exit code.
 * `deps` is injectable for tests: env / now / cwd / log / logError /
 * openSession / harnessAvailability / harnessConfig / executors.
 */
export async function workMain(argv = [], deps = {}) {
  const { flags, positional } = parseWorkArgs(Array.isArray(argv) ? argv : []);
  const sub = positional[0] ?? "help";
  try {
    if (sub === "help" || flags.help === true) {
      out(deps)(WORK_USAGE);
      return 0;
    }
    switch (sub) {
      case "declare": return await cmdDeclare({ flags, positional, deps });
      case "import-plan": return await cmdImportPlan({ flags, positional, deps });
      case "list": return await cmdList({ flags, positional, deps });
      case "show": return await cmdShow({ flags, positional, deps });
      case "ledger": return await cmdLedger({ flags, positional, deps });
      case "task-plan-events": return await cmdTaskPlanEvents({ flags, positional, deps });
      case "nodes": return await cmdNodes({ flags, positional, deps });
      case "domain": return await cmdDomain({ flags, positional, deps });
      case "pause": return await cmdPause({ flags, positional, deps });
      case "resume": return await cmdResume({ flags, positional, deps });
      case "cancel": return await cmdCancel({ flags, positional, deps });
      case "run-now": return await cmdRunNow({ flags, positional, deps });
      case "tick": return await cmdTick({ flags, positional, deps });
      case "up": return await cmdUp({ flags, positional, deps });
      case "audit": return await cmdAudit({ flags, positional, deps });
      default:
        throw Object.assign(new Error(`unknown work subcommand '${sub}'`), { code: "UNKNOWN_COMMAND", exitCode: 2 });
    }
  } catch (err) {
    const payload = errorPayload(err);
    errOut(deps)(JSON.stringify(payload));
    if (Number.isInteger(err?.exitCode)) return err.exitCode;
    if (payload.error.code === "USAGE" || payload.error.code === "UNKNOWN_COMMAND") return 2;
    return 1;
  }
}