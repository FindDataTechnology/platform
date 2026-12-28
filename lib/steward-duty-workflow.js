// ── Steward team duty workflow runner helpers ──────────────────────────────
// (openspec: steward-duty-workflow)
//
// `lib/steward-team-duty.js` answers "who holds the capability"; this module
// answers "how does one duty round actually run on its own":
//   1. collect read-only telemetry for the duty (pump heartbeat, disk, load,
//      swap, facet work store, tide ledger status) — never throws, every probe
//      declares ok:false + error instead of fabricating a healthy reading;
//   2. parse + validate the duty JSON contract the resolved role returns —
//      an unparsable or contract-breaking answer is NEVER healthy/pass;
//   3. offer small formatting helpers for the persisted duty report.
//
//   4. drive ONE duty round end to end (`runStewardDutyRound`) — collection,
//      `planDutyRun` role selection, the duty prompt, the ACP turn (injected
//      `openSession`), JSON contract validation and the report on disk.
//      `scripts/steward-duty-run.mjs` and the `facet work` duty executor
//      (`facet/cli/work-duty-executor.mjs`) are BOTH thin callers of it: the
//      round exists exactly once, so no two prompts/contracts can drift.
//
// Pure/injectable: fs / exec / loadavg / clock / ACP session all passed in, so
// unit tests run offline without real processes or models.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { DUTY_STATUSES, STEWARD_DUTIES, planDutyRun, roleCapabilities } from "./steward-team-duty.js";
import {
  createWatchActState,
  loadActPolicy,
  runWatchActions,
} from "./steward-watch-act.js";
import { agentMessagePgUrl } from "./agent-message-store.js";
import { consumeStewardInbox } from "./steward-inbox-consume.js";
import {
  DEFAULT_READ_BUDGET,
  formatMemoryContext,
  recallDutyContext,
  recordDutyReport,
  resolveMemoryUrl,
  resolveStewardRoleToken,
  stewardMemoryEnvPatch,
} from "./steward-memory-bridge.js";
import { escalationNeeded, recordDutyEscalation, resolveDutyEscalationsOnHealthy } from "./steward-duty-escalation.js";

export const DUTY_REPORT_SCHEMA = "steward-duty-report/1";
export const PUMP_STALE_MS = 10 * 60 * 1000; // 泵心跳超过 10 分钟 = 停摆红线
export const DISK_RED_LINE_GIB = 2;

// ── watch.act 接线（openspec: steward-watch-act）──────────────────────────────
//
// 三重门的第三道门（运行门）落在这一层：`--act` 没传就连策略文件都不读，
// 于是「零写操作」不依赖策略内容，也不靠调用方自觉。前两道门（能力门/策略门）
// 在 lib/steward-watch-act.js 里判定，这里只负责「一轮 duty 该不该进入判定、
// 用谁的身份判定、结果挂到报告的哪一段」。
//
// 纯接缝：`scripts/steward-duty-run.mjs` 与 facet work 值守执行器都走
// `runStewardDutyRound`，不各写一份判定逻辑。exec/策略/时钟可注入 → 单测离线。

export const WATCH_ACT_ROUND_GATES = Object.freeze({
  flagOff: "act-flag-off",
  contractInvalid: "contract-invalid",
});

/**
 * Which role would carry the suggested action? The duty round itself belongs to
 * planner/strategist (observe+report) — they do NOT hold `watch.act`. The role
 * that holds the delegated capability is the escalation target named by
 * `escalate.to`, resolved against the SAME capability matrix the duty resolver
 * reads (`manifest.agents[].serving.card.skills` via `roleCapabilities`).
 */
export function watchActActorForRound({ output, manifest } = {}) {
  const to = isObj(output?.escalate) ? String(output.escalate.to ?? "").trim() : "";
  const caps = roleCapabilities(manifest);
  if (!to) return { id: null, capabilities: [] };
  return { id: to, capabilities: caps.get(to) ?? [] };
}

/**
 * One duty round → the report's `watchAct` section.
 * Gates in order (each returns the same shape with zero decisions/executions):
 *  ① act off → act-flag-off (policy NOT read)
 *  ② contract invalid → contract-invalid (policy NOT read)
 *  ③ status !== issue → status-<value>
 *  ④ no escalate.suggestedAction → no-suggested-action
 *  ⑤ loadActPolicy + runWatchActions (capability/policy/target/limit gates)
 * NEVER changes the round's verdict or exit code.
 */
export function runWatchActForDutyRound({
  output,
  contractOk = false,
  act = false,
  actor = null,
  manifest = null,
  policyPath = null,
  loadPolicy = loadActPolicy,
  exec,
  state = createWatchActState(),
  now,
  timeoutMs,
} = {}) {
  const empty = (enabled, reason, mode = null) => ({ enabled, mode, actor: null, reason, decisions: [], executed: [] });

  if (!act) return empty(false, WATCH_ACT_ROUND_GATES.flagOff);
  if (!contractOk) return empty(true, WATCH_ACT_ROUND_GATES.contractInvalid);

  const status = isObj(output) ? output.status : null;
  if (status !== "issue") return empty(true, `status-${String(status ?? "null")}`);

  const suggested = isObj(output?.escalate) ? output.escalate.suggestedAction : undefined;
  if (!isObj(suggested)) return empty(true, "no-suggested-action");

  const policy = loadPolicy({ path: policyPath ?? undefined });
  const mode = isObj(policy) ? policy.mode : "advise";
  const who = actor ?? (manifest ? watchActActorForRound({ output, manifest }) : null);
  const outcome = runWatchActions({
    actions: [suggested],
    policy,
    actor: who,
    state,
    exec,
    now,
    timeoutMs,
    enabled: true,
  });

  const out = {
    enabled: true,
    mode,
    actor: who && typeof who.id === "string" ? who.id : null,
    reason: isObj(policy) ? String(policy.reason ?? "policy-loaded") : "policy-missing",
    decisions: outcome.decisions,
    executed: outcome.executed,
  };
  if (Array.isArray(policy?.warnings) && policy.warnings.length > 0) out.warnings = [...policy.warnings];
  return out;
}

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function round(n, digits = 2) {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

/**
 * Extract the duty JSON object from the agent's answer text.
 * Accepts: pure JSON, a ```json fenced block, or JSON embedded in prose.
 * Returns {ok:true, value} | {ok:false, error}.
 */
export function parseDutyJsonFromText(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return { ok: false, error: "empty answer text" };
  const attempts = [];
  attempts.push(raw);
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) attempts.push(fenced[1].trim());
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  if (first >= 0 && last > first) attempts.push(raw.slice(first, last + 1));
  for (const candidate of attempts) {
    try {
      const value = JSON.parse(candidate);
      if (isObj(value)) return { ok: true, value };
    } catch { /* try next shape */ }
  }
  return { ok: false, error: "no JSON object found in answer text" };
}

/**
 * Validate the structured duty output contract:
 *   {status:"healthy|issue|unknown", summary, evidence:[{command,result}],
 *    changes:[...], escalate:null|{to,reason,options?}, needsUserDecision}
 * Returns {ok, errors}. `ok:false` means the answer is NOT a valid verdict —
 * callers must not translate it into healthy/pass.
 */
export function validateDutyOutput(output) {
  const errors = [];
  if (!isObj(output)) return { ok: false, errors: ["duty output must be a JSON object"] };
  if (!DUTY_STATUSES.includes(output.status)) {
    errors.push(`status must be one of ${DUTY_STATUSES.join("|")} (got ${JSON.stringify(output.status)})`);
  }
  if (typeof output.summary !== "string" || !output.summary.trim()) {
    errors.push("summary must be a non-empty string");
  }
  if (!Array.isArray(output.evidence)) {
    errors.push("evidence must be an array");
  } else if (output.evidence.length === 0) {
    errors.push("evidence must not be empty (读不到证据时只能 status=unknown)");
  } else {
    output.evidence.forEach((item, i) => {
      if (!isObj(item)) {
        errors.push(`evidence[${i}] must be an object`);
        return;
      }
      if (typeof item.command !== "string" || !item.command.trim()) errors.push(`evidence[${i}].command must be a non-empty string`);
      if (typeof item.result !== "string" || !item.result.trim()) errors.push(`evidence[${i}].result must be a non-empty string`);
    });
  }
  if (!Array.isArray(output.changes)) errors.push("changes must be an array");
  if (output.activeIncidents !== undefined) {
    if (!Array.isArray(output.activeIncidents)) {
      errors.push("activeIncidents must be an array when present");
    } else {
      output.activeIncidents.forEach((raw, i) => {
        if (typeof raw !== "string" || !raw.trim() || raw.length > 80) {
          errors.push(`activeIncidents[${i}] must be a non-empty incidentKey (<=80 chars)`);
        }
      });
    }
  }
  if (output.escalate !== null) {
    if (!isObj(output.escalate)) errors.push("escalate must be null or an object");
    else {
      if (typeof output.escalate.to !== "string" || !output.escalate.to.trim()) errors.push("escalate.to must be a non-empty string");
      if (typeof output.escalate.reason !== "string" || !output.escalate.reason.trim()) errors.push("escalate.reason must be a non-empty string");
      if (output.escalate.incidentKey !== undefined
        && (typeof output.escalate.incidentKey !== "string" || !output.escalate.incidentKey.trim() || output.escalate.incidentKey.length > 80)) {
        errors.push("escalate.incidentKey must be a non-empty string (<=80 chars) when present");
      }
      if (output.escalate.options !== undefined && !Array.isArray(output.escalate.options)) errors.push("escalate.options must be an array when present");
      // openspec: steward-watch-act — 可选 suggestedAction={type,target,reason} 是 watch.act
      // 的唯一动作来源；形状不合法算契约失败，不静默忽略、不进入动作判定。
      const suggested = output.escalate.suggestedAction;
      if (suggested !== undefined && suggested !== null) {
        if (!isObj(suggested)) {
          errors.push("escalate.suggestedAction must be null or an object when present");
        } else {
          for (const key of ["type", "target", "reason"]) {
            if (typeof suggested[key] !== "string" || !suggested[key].trim()) {
              errors.push(`escalate.suggestedAction.${key} must be a non-empty string`);
            }
          }
        }
      }
    }
  }
  if (typeof output.needsUserDecision !== "boolean") errors.push("needsUserDecision must be boolean");
  return { ok: errors.length === 0, errors };
}

function defaultExec(file, args, { timeout = 15_000, env = process.env } = {}) {
  try {
    const out = execFileSync(file, args, {
      encoding: "utf8",
      timeout,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 8 << 20,
    });
    return { ok: true, code: 0, stdout: String(out ?? "") };
  } catch (err) {
    return {
      ok: false,
      code: typeof err?.status === "number" ? err.status : null,
      stdout: String(err?.stdout ?? ""),
      error: String(err?.message ?? err).slice(0, 240),
    };
  }
}

function parseDfK(stdout) {
  const lines = String(stdout ?? "").trim().split("\n").filter(Boolean);
  if (lines.length < 2) return null;
  // macOS/BSD df -k: Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted-on
  // GNU df -k:       Filesystem       1K-blocks     Used Available Use% Mounted on
  const parts = lines[lines.length - 1].trim().split(/\s+/);
  const avail = Number(parts[3]);
  const capRaw = String(parts[4] ?? "").replace("%", "");
  if (!Number.isFinite(avail)) return null;
  const usedPercent = Number(capRaw);
  return {
    availKiB: avail,
    availGiB: round(avail / 1024 / 1024, 2),
    usedPercent: Number.isFinite(usedPercent) ? usedPercent : null,
  };
}

function parseSwapTotal(stdout) {
  // macOS: "total = 3072.00M  used = 2709.00M  free = 363.00M  (encrypted)"
  const m = String(stdout ?? "").match(/total\s*=\s*([\d.]+)M\s+used\s*=\s*([\d.]+)M/i);
  if (!m) return null;
  const totalMiB = Number(m[1]);
  const usedMiB = Number(m[2]);
  if (!Number.isFinite(totalMiB) || !Number.isFinite(usedMiB)) return null;
  return {
    totalMiB: round(totalMiB, 0),
    usedMiB: round(usedMiB, 0),
    usedPercent: totalMiB > 0 ? round((usedMiB / totalMiB) * 100, 0) : null,
  };
}

/**
 * Read-only telemetry for one `tide-watch` duty round. Every probe is
 * independent: a failing probe lands as `{ok:false, error}` in its slot and
 * never aborts the collection. Returns {collectedAt, host, pump, disk, load,
 * swap, facetWork, tide, flags}.
 */
export function collectTideWatchInput(opts = {}) {
  const {
    now = Date.now(),
    home = os.homedir(),
    repoRoot = process.cwd(),
    env = process.env,
    readFileSync = (p) => fs.readFileSync(p, "utf8"),
    exec = defaultExec,
    loadavg = () => os.loadavg(),
    hostname = () => os.hostname(),
    nodeBin = process.execPath,
  } = opts;

  const out = {
    collectedAt: new Date(now).toISOString(),
    host: (() => { try { return hostname(); } catch { return null; } })(),
    pump: null,
    disk: null,
    load: null,
    swap: null,
    facetWork: null,
    tide: null,
    runtime: null,
    flags: [],
  };

  // 1) pump heartbeat + processes
  const pump = { heartbeatAt: null, heartbeatAgeMs: null, heartbeatFresh: false, launchAlive: null, slotWorkers: null };
  try {
    const raw = String(readFileSync(path.join(home, ".facet", "dispatch", "pump.heartbeat")) ?? "").trim();
    const ts = Number(raw);
    if (Number.isFinite(ts) && ts > 0) {
      pump.heartbeatAt = ts;
      pump.heartbeatAgeMs = now - ts;
      pump.heartbeatFresh = pump.heartbeatAgeMs <= PUMP_STALE_MS && pump.heartbeatAgeMs >= -60_000;
    } else {
      pump.error = "pump.heartbeat is not an epoch-ms number";
    }
  } catch (err) {
    pump.error = `read pump.heartbeat failed: ${String(err?.message ?? err).slice(0, 120)}`;
  }
  try {
    const pg = exec("pgrep", ["-f", "tide-launch"], { timeout: 5_000, env });
    pump.launchAlive = pg.ok ? String(pg.stdout ?? "").trim().length > 0 : null;
    const sw = exec("pgrep", ["-f", "tide-slot-worker"], { timeout: 5_000, env });
    pump.slotWorkers = sw.ok ? String(sw.stdout ?? "").trim().split("\n").filter(Boolean).length : null;
  } catch { /* process probe is best-effort */ }
  out.pump = pump;
  if (pump.heartbeatAgeMs === null || !pump.heartbeatFresh) out.flags.push("pump_heartbeat_stale_or_unreadable");

  // 2) disk
  try {
    const r = exec("df", ["-k", "/"], { timeout: 8_000, env });
    const parsed = r.ok ? parseDfK(r.stdout) : null;
    out.disk = parsed ? { ok: true, mount: "/", ...parsed } : { ok: false, error: r.error ?? "df output not parseable" };
  } catch (err) {
    out.disk = { ok: false, error: String(err?.message ?? err).slice(0, 160) };
  }
  if (out.disk?.ok && out.disk.availGiB < DISK_RED_LINE_GIB) out.flags.push("disk_below_red_line");

  // 3) load average
  try {
    const la = loadavg();
    out.load = { ok: true, load1: round(Number(la[0]), 2), load5: round(Number(la[1]), 2), load15: round(Number(la[2]), 2) };
  } catch (err) {
    out.load = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
  }

  // 4) swap
  try {
    const sw = exec("sysctl", ["-n", "vm.swapusage"], { timeout: 5_000, env });
    const parsed = sw.ok ? parseSwapTotal(sw.stdout) : null;
    out.swap = parsed ? { ok: true, ...parsed } : { ok: false, error: sw.error ?? "vm.swapusage not parseable" };
  } catch (err) {
    out.swap = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
  }

  // 5) facet work store (FACET work runtime)
  try {
    const r = exec(env.FACET_BIN || "facet", ["work", "list", "--json"], { timeout: 12_000, env });
    let parsed = null;
    if (r.ok) { try { parsed = JSON.parse(String(r.stdout ?? "").trim()); } catch { parsed = null; } }
    out.facetWork = parsed && parsed.ok
      ? { ok: true, backend: parsed.backend ?? null, space: parsed.space ?? null, count: Number(parsed.count ?? (Array.isArray(parsed.tasks) ? parsed.tasks.length : 0)) }
      : { ok: false, error: r.error ?? "facet work list output not parseable" };
  } catch (err) {
    out.facetWork = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
  }

  // 6) tide ledger status (read-only CLI; same env as the runner)
  try {
    const script = path.join(repoRoot, "scripts", "tide.mjs");
    const r = exec(nodeBin, [script, "status", "--json"], { timeout: 30_000, env });
    let parsed = null;
    if (r.ok) {
      const raw = String(r.stdout ?? "");
      const start = raw.indexOf("{");
      if (start >= 0) { try { parsed = JSON.parse(raw.slice(start)); } catch { parsed = null; } }
    }
    if (parsed && Array.isArray(parsed.waves)) {
      const waves = parsed.waves;
      const openWaves = waves.filter((w) => w.status === "open");
      out.tide = {
        ok: true,
        ledger: env.TIDE_PG_HOST ? "pg" : "sqlite-shadow",
        waves: waves.length,
        openWaves: openWaves.length,
        openDetailLimit: 6,
        openTruncated: openWaves.length > 6,
        open: openWaves.slice(0, 6).map((w) => ({
          waveId: w.waveId ?? null,
          status: w.status ?? null,
          tasks: w.tasks ?? null,
          counts: w.counts ?? null,
          changes: Array.isArray(w.changes) ? w.changes.map((c) => c?.changeId ?? c).slice(0, 4) : [],
        })),
      };
    } else {
      out.tide = { ok: false, error: r.error ?? "tide status output not parseable" };
    }
  } catch (err) {
    out.tide = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
  }

  // 7) 只读聚合快照（GET /api/tide/runtime?view=summary）：槽位/泵/plan/tasks/蓝图/
  // 服务/资源/CI/最近错误一次拿全，值守不用再逐个 ps/psql/tail。只读，不触发操作。
  try {
    const base = String(env.FACET_BROKER_URL || "http://127.0.0.1:3155").replace(/\/+$/, "");
    const r = exec("curl", ["-sS", "-m", "10", `${base}/api/tide/runtime?view=summary`], { timeout: 12_000, env });
    let parsed = null;
    if (r.ok) { try { parsed = JSON.parse(String(r.stdout ?? "").trim()); } catch { parsed = null; } }
    if (parsed && parsed.ok) {
      out.runtime = {
        ok: true,
        schema: parsed.schema ?? null,
        observedAt: parsed.observedAt ?? null,
        ageMs: parsed.ageMs ?? null,
        stale: Boolean(parsed.stale),
        degraded: Boolean(parsed.degraded),
        summary: parsed.summary ?? null,
      };
    } else {
      out.runtime = { ok: false, error: r.error ?? "runtime snapshot output not parseable" };
    }
  } catch (err) {
    out.runtime = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
  }

  return out;
}

/**
 * Deterministic healthy verdict for the routine tide-watch round.
 *
 * `collectTideWatchInput` already probes every metric we care about. When all
 * probes are readable, fresh, and unflagged, there is nothing for a model to
 * decide — spawning Doubao every 30 minutes just to say "all green" burned
 * tokens on ~100+ identical rounds. Return the same structured verdict the
 * agent would have returned (validated by validateDutyOutput in the caller),
 * or null when any probe is missing/flagged so the ACP path can investigate.
 */
export function deterministicTideWatchHealthy(input) {
  if (!isObj(input)) return null;
  const pump = input.pump;
  const disk = input.disk;
  const runtime = input.runtime;
  const facetWork = input.facetWork;
  const tide = input.tide;
  const flags = Array.isArray(input.flags) ? input.flags : null;
  const healthy =
    flags !== null && flags.length === 0
    && isObj(pump) && pump.heartbeatFresh === true && pump.launchAlive !== false
    && isObj(disk) && disk.ok === true
    && isObj(runtime) && runtime.ok === true && runtime.stale !== true && runtime.degraded !== true
    && isObj(facetWork) && facetWork.ok === true
    && isObj(tide) && tide.ok === true;
  if (!healthy) return null;

  const evidence = [
    {
      command: "pump.heartbeat + pgrep tide-launch/tide-slot-worker",
      result: `heartbeatFresh=${pump.heartbeatFresh}; ageMs=${pump.heartbeatAgeMs}; launchAlive=${pump.launchAlive}; slotWorkers=${pump.slotWorkers}`,
    },
    {
      command: "df -k /",
      result: `availGiB=${disk.availGiB}; usedPercent=${disk.usedPercent}`,
    },
    {
      command: "GET /api/tide/runtime?view=summary",
      result: `ok=true; stale=${runtime.stale}; degraded=${runtime.degraded}; observedAt=${runtime.observedAt ?? "null"}`,
    },
    {
      command: "facet work list --json",
      result: `ok=true; backend=${facetWork.backend ?? "null"}; count=${facetWork.count ?? "null"}`,
    },
    {
      command: "tide status --json",
      result: `ok=true; waves=${tide.waves}; openWaves=${tide.openWaves}`,
    },
  ];
  if (isObj(input.load) && input.load.ok === true) {
    evidence.push({ command: "os.loadavg", result: `load1=${input.load.load1}; load5=${input.load.load5}; load15=${input.load.load15}` });
  }
  if (isObj(input.swap) && input.swap.ok === true) {
    evidence.push({ command: "sysctl -n vm.swapusage", result: `usedMiB=${input.swap.usedMiB}; totalMiB=${input.swap.totalMiB}; usedPercent=${input.swap.usedPercent}` });
  }
  return {
    status: "healthy",
    summary: `常规巡检（确定性指标，未调用模型）：指标全部正常；pump 心跳 ${pump.heartbeatAgeMs}ms 内，磁盘可用 ${disk.availGiB}GiB，runtime 未降级，tide 开放波次 ${tide.openWaves}/${tide.waves}，facet work 可读（${facetWork.count} 条）。`,
    evidence,
    changes: [],
    escalate: null,
    needsUserDecision: false,
    activeIncidents: [],
  };
}
// (openspec: steward-team-memory-wiring 1.2)
//
// 这一层只做「编排」，读写两面在 lib/steward-memory-bridge.js。分工的理由是
// 判据要能脱离 ACP 会话验证：prompt 长什么样、env 加了哪几个键、报告里
// memory 字段写什么，全部是可断言的纯结果；真会话/真网络不在这一层。

/** 轮前检索结果在 prompt 里的段标题。位置由 design 钉死：只读硬约束之后、输出契约之前。 */
export const MEMORY_CONTEXT_HEADING = "## 已有记忆与知识（轮前检索）";
/** prompt 里「输出契约」那一段的标题；注入点就在它前面。 */
export const DUTY_OUTPUT_HEADING = "## 输出要求";

/**
 * 把有界的记忆块插进 duty prompt。
 *
 * `block` 为空时**原样返回**（字节等价）：没有记忆不产生空标题——那会被读成
 * 「查过了，什么都没有」，而实际可能是「没令牌、没查」。
 */
export function injectMemoryContext(prompt, block) {
  const text = String(prompt ?? "");
  const body = String(block ?? "").trim();
  if (!body) return text;
  const section = `${MEMORY_CONTEXT_HEADING}\n\n${body}`;
  const at = text.indexOf(DUTY_OUTPUT_HEADING);
  if (at < 0) {
    const head = text.replace(/\s+$/, "");
    return head ? `${head}\n\n${section}` : section;
  }
  return `${text.slice(0, at)}${section}\n\n${text.slice(at)}`;
}

/**
 * 一轮值守的「memory 面」组装：解令牌 → recall → 有界拼 prompt → env 补丁。
 *
 * 三种结局都落成同一个形状，调用方只需读 `memory`：
 *   · 显式关闭 → `{wired:false, reason:"disabled-by-flag"}`
 *   · 无令牌   → `{wired:false, reason:"no-role-token"}`（round 照常跑，只是没记忆）
 *   · 有令牌   → `{wired:true, role, project, source, recalled}`；服务不可达时
 *                `recalled.skipped` 里逐条写清 (`memory-unreachable` …)
 */
export async function prepareDutyMemory({
  duty,
  role,
  prompt = "",
  env = process.env,
  home = os.homedir(),
  budget = DEFAULT_READ_BUDGET,
  disabled = false,
  memoryUrl,
  harness = "",
  fetchImpl,
  knowledge,
  client,
  readFileSync,
  tokensDoc,
} = {}) {
  const roleId = String(role ?? "").trim() || null;
  const empty = { memories: 0, knowledge: 0, skipped: [] };
  const base = {
    memory: { wired: false, role: roleId, project: null, source: null, reason: null, recalled: empty, contextChars: 0 },
    prompt: String(prompt ?? ""),
    envPatch: {},
    record: null,
  };

  if (disabled) {
    base.memory.reason = "disabled-by-flag";
    base.memory.recalled = { ...empty, skipped: [{ source: "bridge", reason: "disabled-by-flag" }] };
    return base;
  }

  const resolved = resolveStewardRoleToken({ role: roleId ?? "", env, home, readFileSync, tokensDoc });
  if (!resolved) {
    base.memory.reason = "no-role-token";
    base.memory.recalled = { ...empty, skipped: [{ source: "bridge", reason: "no-role-token" }] };
    return base;
  }

  const recalled = await recallDutyContext({
    duty,
    role: roleId,
    token: resolved.token,
    url: memoryUrl,
    env,
    fetchImpl,
    client,
    knowledge,
  });
  const budgetChars = Number(budget) > 0 ? Number(budget) : DEFAULT_READ_BUDGET;
  const block = formatMemoryContext(recalled, budgetChars);

  return {
    memory: {
      wired: true,
      role: resolved.role,
      project: resolved.project,
      source: resolved.source,
      reason: null,
      recalled: {
        memories: recalled.memories.length,
        knowledge: recalled.knowledge.length,
        skipped: recalled.skipped,
      },
      contextChars: block.length,
    },
    prompt: injectMemoryContext(prompt, block),
    envPatch: stewardMemoryEnvPatch({ harness, token: resolved.token }),
    // 端点在这里定一次：会话 env 里的 `FACET_MEMORY_MCP_URL` 与轮前 recall 必须是
    // 同一个 fd-memory，否则「查到的记忆」和「会话能查到的记忆」是两份。
    record: { duty, role: resolved.role, token: resolved.token, url: resolveMemoryUrl({ url: memoryUrl, env }), client },
  };
}

/**
 * 轮后把判词写回永忆。`prepared.record` 为空（关闭/无令牌）时直接返回
 * `written:false` 并把原因留痕——不抛、不改判词。
 */
export async function recordRoundMemory({ prepared, report, reportPath = null, now = Date.now(), fetchImpl } = {}) {
  const handle = prepared?.record;
  if (!handle) {
    const reason = prepared?.memory?.reason ?? "no-role-token";
    return { written: false, page: null, skipped: [{ source: "fd-memory", reason }] };
  }
  return recordDutyReport({
    duty: handle.duty,
    role: handle.role,
    token: handle.token,
    url: handle.url,
    client: handle.client,
    fetchImpl,
    report,
    reportPath,
    now,
  });
}

/**
 * 报告里的 `memory` 元数据（`steward-duty-report/1` 的可选新增字段）。
 * 只陈述发生过的事：没写就是 `written:false`，没挂上就是 `wired:false`。
 */
export function dutyMemoryReport({ memory, record = null } = {}) {
  const recalled = memory?.recalled ?? { memories: 0, knowledge: 0, skipped: [] };
  return {
    wired: memory?.wired === true,
    role: memory?.role ?? null,
    project: memory?.project ?? null,
    source: memory?.source ?? null,
    reason: memory?.reason ?? null,
    recalled: {
      memories: Number(recalled.memories ?? 0),
      knowledge: Number(recalled.knowledge ?? 0),
      skipped: Array.isArray(recalled.skipped) ? recalled.skipped : [],
    },
    contextChars: Number(memory?.contextChars ?? 0),
    written: record?.written === true,
    page: record?.page ?? null,
    skipped: Array.isArray(record?.skipped) ? record.skipped : [],
  };
}

/** `20261224-0033` style stamp from an epoch-ms clock, in local time. */
export function reportStamp(now = Date.now()) {
  const d = new Date(now);
  const p2 = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

/** File name for a persisted duty report. */
export function dutyReportFileName({ duty, status, now = Date.now() }) {
  const safeDuty = String(duty ?? "duty").replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeStatus = String(status ?? "invalid").replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${reportStamp(now)}-${safeDuty}-${safeStatus}.json`;
}

/**
 * Never overwrite an existing duty report.
 *
 * The stamp is second-resolution, so two rounds that settle in the same second
 * with the same duty+status (a retry, or the runner and the `facet work`
 * executor on one fixture) map to ONE file name. Overwriting would silently
 * destroy the earlier round's audit artifact — the design's whole claim is
 * 「报告落盘且可审计」. A taken name gets `-2`, `-3` … : the first written
 * report keeps the plain name and every later round keeps its own file.
 */
export function uniqueReportPath(basePath, { exists = (p) => fs.existsSync(p), limit = 100 } = {}) {
  if (!exists(basePath)) return basePath;
  const ext = path.extname(basePath);
  const stem = basePath.slice(0, basePath.length - ext.length);
  for (let i = 2; i <= limit; i += 1) {
    const candidate = `${stem}-${i}${ext}`;
    if (!exists(candidate)) return candidate;
  }
  return `${stem}-${Date.now().toString(36)}${ext}`;
}

// ── One shared duty round ──────────────────────────────────────────────────
// Exit codes are a contract shared by the CLI runner and the `facet work`
// executor — never conflate `unknown` with a pass:
//   0 healthy · 3 issue · 4 unknown · 1 run/contract failure · 2 config
export const DUTY_EXIT_CODES = Object.freeze({ healthy: 0, issue: 3, unknown: 4, invalid: 1, config: 2 });

const DEFAULT_REPORT_SUBDIR = path.join(".facet", "data", "steward-duty", "reports");

/** Where duty reports land: --out-dir > STEWARD_DUTY_REPORT_DIR > ~/.facet/... */
export function dutyReportDir({ outDir = null, env = process.env, home = os.homedir() } = {}) {
  const explicit = typeof outDir === "string" && outDir.trim() ? path.resolve(outDir.trim()) : null;
  const fromEnv = typeof env?.STEWARD_DUTY_REPORT_DIR === "string" && env.STEWARD_DUTY_REPORT_DIR.trim()
    ? path.resolve(env.STEWARD_DUTY_REPORT_DIR.trim())
    : null;
  return explicit ?? fromEnv ?? path.join(home || os.homedir(), DEFAULT_REPORT_SUBDIR);
}

// 值守即闭环 (openspec: facet-agent-comm 2.2): every real tide-watch round also
// scans the Tide收尾 blockers and reads the steward inbox. Best-effort by
// design — a missing PG target / unreadable store is recorded, never fatal.
export function readBoardProbeState({ home = os.homedir(), env = process.env, now = Date.now() } = {}) {
  const statePath = env.TIDE_BOARD_PROBE_STATE || path.join(home, ".facet", "tide-board-probe.state.json");
  try {
    const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    const lastAt = Number(state?.lastAt) || null;
    return {
      ok: true,
      source: statePath,
      rc: state?.rc ?? null,
      okState: state?.ok === true && state?.rc === 0 && !state?.error,
      error: state?.error ?? null,
      failedFaces: Array.isArray(state?.failedFaces) ? state.failedFaces : [],
      lastAt: lastAt ? new Date(lastAt).toISOString() : null,
      ageMs: lastAt ? Math.max(0, now - lastAt) : null,
      stale: lastAt ? (now - lastAt) > 45 * 60_000 : true,
    };
  } catch (err) {
    return { ok: false, source: statePath, error: String(err?.message ?? err).slice(0, 160) };
  }
}

async function enrichTideWatchInput(input, { env = process.env, now = Date.now(), home = os.homedir() } = {}) {
  let store = null;
  try {
    store = await import("./agent-message-store.js");
  } catch (err) {
    input.blockerScan = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
    input.agentInbox = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
    return input;
  }
  try {
    if (String(env.TIDE_BLOCKER_SCAN ?? "1") !== "0" && store.agentMessagePgUrl(env)) {
      const { scanMain } = await import("../scripts/tide-blocker-scan.mjs");
      let scanOut = "";
      const sink = { write: (chunk) => { scanOut += String(chunk); } };
      const rc = await scanMain(["--since", env.TIDE_BLOCKER_SINCE || "2h"], { stdout: sink, stderr: sink, env });
      let summary = null;
      try { summary = JSON.parse(scanOut.trim().split("\n").pop() || "null"); } catch { summary = null; }
      input.blockerScan = summary ? { rc, ...summary } : { rc };
    }
  } catch (err) {
    input.blockerScan = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
  }
  try {
    input.agentInbox = store.collectStewardInbox({ env, now });
  } catch (err) {
    input.agentInbox = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
  }
  input.boardProbe = readBoardProbeState({ home, env, now });
  try {
    if (store.agentMessagePgUrl(env)) {
      const escMod = await import("./steward-duty-escalation.js");
      const open = escMod.listDutyEscalations({ duty: "tide-watch", env });
      input.dutyEscalations = {
        ok: true,
        open: open.slice(0, 20).map((m) => ({
          id: m.id,
          incidentKey: escMod.dutyEscalationIncidentKey(m),
          state: m.state,
          occurrences: m.occurrences ?? 1,
          title: String(m.title ?? "").slice(0, 160),
          updatedAt: m.updatedAt ?? null,
        })),
      };
    }
  } catch (err) {
    input.dutyEscalations = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
  }
  return input;
}

/**
 * Collect the round's input: an injected fixture wins, else the duty's own
 * read-only collector, else an honest empty input (tide-diagnose expects the
 * caller to supply context).
 * Returns {input, inputSource}; throws only when the caller's fixture is bad.
 */
export async function collectDutyInput({
  duty = "tide-watch",
  fixture = null,
  fixturePath = null,
  collect = null,
  now = Date.now(),
  home = os.homedir(),
  repoRoot = process.cwd(),
  env = process.env,
  collectOpts = null,
} = {}) {
  if (typeof collect === "function") {
    const produced = await collect({ duty, now, home, repoRoot, env });
    const input = produced && typeof produced === "object" && "input" in produced ? produced.input : produced;
    return { input: input ?? {}, inputSource: produced?.inputSource ?? { kind: "injected" } };
  }
  if (fixture !== null && fixture !== undefined) {
    return {
      input: fixture,
      inputSource: { kind: "fixture", path: fixturePath ? path.resolve(fixturePath) : null },
    };
  }
  if (duty === "tide-watch") {
    const input = collectTideWatchInput({ now, home, repoRoot, env, ...(collectOpts ?? {}) });
    await enrichTideWatchInput(input, { env, now, home });
    return { input, inputSource: { kind: "collected", collector: "steward-duty-workflow.collectTideWatchInput" } };
  }
  return {
    input: {},
    inputSource: { kind: "empty", note: "tide-diagnose expects caller-provided context via --fixture" },
  };
}

function reportBody({ plan, planned, harness, inputSource, input, chat, status, validated, errors, output, workDir, runAt }) {
  return {
    schema: DUTY_REPORT_SCHEMA,
    duty: plan.duty.id,
    runAt: new Date(runAt).toISOString(),
    harness,
    planned,
    inputSource,
    input,
    chat,
    verdict: { status, validated, errors, output },
    workDir,
  };
}

/**
 * Run ONE duty round. The single implementation behind both entry points.
 *
 * `openSession(ctx)` is the ACP seam (the ONLY model-facing part) and is
 * required — ctx = {duty, title, planned, plan, prompt, promptChars, harness,
 * packPath, packId, workDir, timeoutMs, taskId, env, task}. It returns either
 * `{session, chat?}` or a bare session; `session.turn(prompt, {taskId})`
 * resolves `{text, stopReason?, chat?}`. A session that cannot be opened, a
 * turn that throws, or a handle without `turn()` is a FAILED round — never a
 * fabricated pass.
 *
 * Returns `{exitCode, ok, stage, ...}`; the bodies keep the historic runner
 * shapes (`stage:"plan"` for --plan-only, `stage:"done"` afterwards).
 */
export async function runStewardDutyRound(options = {}) {
  const {
    duty: rawDuty = "tide-watch",
    manifest = null,
    fixture = null,
    fixturePath = null,
    collect = null,
    collectOpts = null,
    unavailable = [],
    openSession = null,
    harness = "doubao",
    packPath = null,
    packId = null,
    taskId = null,
    task = null,
    workDir = null,
    outDir = null,
    noWrite = false,
    planOnly = false,
    consumeInbox = true,
    noMemory = false,
    memoryUrl = null,
    memoryFetchImpl = undefined,
    memoryClient = undefined,
    memoryKnowledge = undefined,
    escalation = true,
    escalationStore = null,
    escalationSqlitePath = null,
    // openspec: steward-watch-act — 运行门默认关闭：不传 act 时连策略文件都不读。
    act = false,
    actPolicyPath = null,
    timeoutMs = 840_000,
    now = Date.now(),
    env = process.env,
    home = os.homedir(),
    repoRoot = process.cwd(),
  } = options;

  const dutyId = typeof rawDuty === "string" ? rawDuty.trim() : "";
  if (!dutyId || !STEWARD_DUTIES[dutyId]) {
    return {
      exitCode: DUTY_EXIT_CODES.config,
      ok: false,
      stage: "args",
      error: {
        code: "UNKNOWN_DUTY",
        message: `unknown duty: ${String(rawDuty)}; known: ${Object.keys(STEWARD_DUTIES).join(", ")}`,
      },
    };
  }

  let collected;
  try {
    collected = await collectDutyInput({ duty: dutyId, fixture, fixturePath, collect, collectOpts, now, home, repoRoot, env });
  } catch (err) {
    return {
      exitCode: DUTY_EXIT_CODES.invalid,
      ok: false,
      stage: "input",
      duty: dutyId,
      error: { code: "INPUT_FAILED", message: String(err?.message ?? err).slice(0, 300) },
    };
  }
  const { input, inputSource } = collected;
  // Routine healthy tide-watch rounds are pure metric checks; skip the ACP
  // model turn unless a probe is missing or flagged. Fixture/injected inputs
  // (tests, diagnostics) keep the original model path untouched.
  const deterministicHealthy =
    dutyId === "tide-watch"
    && fixture == null
    && !fixturePath
    && inputSource?.kind === "collected"
    && String(env?.STEWARD_WATCH_DETERMINISTIC ?? "1") !== "0"
      ? deterministicTideWatchHealthy(input)
      : null;

  const plan = planDutyRun({ manifest, duty: dutyId, input, unavailable: Array.isArray(unavailable) ? unavailable : [] });
  if (!plan.ok) {
    return { exitCode: DUTY_EXIT_CODES.config, ok: false, stage: "resolve", duty: dutyId, error: plan.error, input, inputSource };
  }
  const planned = {
    duty: plan.duty.id,
    title: plan.duty.title,
    ownerTeam: plan.ownerTeam,
    assignee: plan.assignee,
    capabilities: plan.capabilities,
    candidates: plan.candidates,
    escalation: plan.escalation,
    reason: plan.reason,
  };
  const prompt = String(plan.prompt ?? "");

  if (planOnly) {
    return {
      exitCode: 0,
      ok: true,
      stage: "plan",
      duty: plan.duty.id,
      planned,
      inputSource,
      input,
      promptChars: prompt.length,
      prompt,
    };
  }

  // A work dir that cannot be prepared is a failed round, never an exception
  // thrown out of the shared round: both callers (the CLI runner and the
  // `facet work` executor) settle on the structured body, not a stack trace.
  let resolvedWorkDir;
  try {
    resolvedWorkDir = path.resolve(workDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "steward-duty-round-")));
    fs.mkdirSync(resolvedWorkDir, { recursive: true });
  } catch (err) {
    return {
      exitCode: DUTY_EXIT_CODES.invalid,
      ok: false,
      stage: "session",
      duty: plan.duty.id,
      planned,
      inputSource,
      input,
      error: { code: "WORKDIR_FAILED", message: `cannot prepare work dir: ${String(err?.message ?? err).slice(0, 240)}` },
    };
  }
  const runAt = now;
  const reportDir = dutyReportDir({ outDir, env, home });

  if (typeof openSession !== "function" && !deterministicHealthy) {
    return {
      exitCode: DUTY_EXIT_CODES.config,
      ok: false,
      stage: "session",
      duty: plan.duty.id,
      planned,
      inputSource,
      input,
      workDir: resolvedWorkDir,
      error: { code: "NO_SESSION_OPENER", message: "runStewardDutyRound needs an openSession implementation (the ACP seam)" },
    };
  }

  // 轮前：解岗位令牌 → recall → 有界拼进 prompt → 令牌进会话 env。
  // 任何失败都降级为 memory.wired=false / skipped，不阻断只读值守。
  const declaredBudget = Number(manifest?.memory?.read?.budget);
  let memoryPrepared;
  if (deterministicHealthy) {
    memoryPrepared = {
      memory: {
        wired: false,
        role: plan.assignee?.id ?? null,
        project: null,
        source: null,
        reason: "deterministic-metrics-only",
        recalled: { memories: 0, knowledge: 0, skipped: [{ source: "deterministic", reason: "metrics-healthy" }] },
        contextChars: 0,
      },
      prompt,
      envPatch: {},
      record: null,
    };
  } else {
    try {
      memoryPrepared = await prepareDutyMemory({
      duty: plan.duty.id,
      role: plan.assignee?.id ?? null,
      prompt,
      env,
      home,
      budget: Number.isFinite(declaredBudget) && declaredBudget > 0 ? declaredBudget : undefined,
      disabled: noMemory === true,
      memoryUrl: memoryUrl ?? undefined,
      harness,
      ...(memoryFetchImpl !== undefined ? { fetchImpl: memoryFetchImpl } : {}),
      ...(memoryClient !== undefined ? { client: memoryClient } : {}),
      ...(memoryKnowledge !== undefined ? { knowledge: memoryKnowledge } : {}),
    });
  } catch (err) {
    memoryPrepared = {
      memory: {
        wired: false,
        role: plan.assignee?.id ?? null,
        project: null,
        source: null,
        reason: "memory-prepare-failed",
        recalled: { memories: 0, knowledge: 0, skipped: [{ source: "bridge", reason: "memory-prepare-failed", detail: String(err?.message ?? err).slice(0, 160) }] },
        contextChars: 0,
      },
      prompt,
      envPatch: {},
      record: null,
    };
  }
  }
  const roundPrompt = memoryPrepared.prompt;
  const sessionEnv = { ...env, ...(memoryPrepared.envPatch ?? {}) };

  const ctx = {
    duty: plan.duty.id,
    title: plan.duty.title,
    planned,
    plan,
    prompt: roundPrompt,
    promptChars: roundPrompt.length,
    harness,
    packPath,
    packId,
    workDir: resolvedWorkDir,
    timeoutMs,
    taskId: taskId ?? task?.id ?? null,
    task,
    env: sessionEnv,
    memory: dutyMemoryReport({ memory: memoryPrepared.memory }),
  };

  const finish = async ({ exitCode, status, validated, errors, output, chat = {}, reportWriteError = null }) => {
    const chatOut = {
      ok: chat.ok !== false,
      exitCode: chat.exitCode ?? null,
      signal: chat.signal ?? null,
      elapsedMs: chat.elapsedMs ?? null,
      stopReason: chat.stopReason ?? null,
      harness: chat.harness ?? null,
      error: chat.error ?? null,
    };
    // facet-agent-comm 值守闭环（2026-12-25）：真机 tide-watch 轮次用 Tide 台账事实消费
    // 一批 role:tide-steward 收件箱（archived/done → resolve；仍 in-flight → ack 认领）。
    // fixture / --no-consume-inbox / STEWARD_INBOX_CONSUME=0 跳过，一条都不写。
    let inboxConsume = null;
    if (
      consumeInbox !== false &&
      !fixturePath &&
      plan.duty.id === "tide-watch" &&
      inputSource?.kind === "collected" &&
      String(env?.STEWARD_INBOX_CONSUME ?? "1") !== "0" &&
      agentMessagePgUrl(env)
    ) {
      try {
        const lim = Number(env?.STEWARD_INBOX_CONSUME_LIMIT ?? "") || 40;
        inboxConsume = consumeStewardInbox({ env, limit: lim, apply: true, now: runAt });
      } catch (err) {
        inboxConsume = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
      }
    }
    const report = reportBody({
      plan, planned, harness, inputSource, input, chat: chatOut,
      status, validated, errors, output, workDir: resolvedWorkDir, runAt,
    });
    // openspec: steward-watch-act — 只有「act + 契约通过 + status=issue +
    // suggestedAction + 策略/能力/白名单命中」才执行；默认 act=false 时连策略
    // 文件都不读。动作失败只落 ok:false，不改写判词与退出码。
    const watchAct = runWatchActForDutyRound({
      output,
      contractOk: Boolean(validated),
      act: Boolean(act),
      manifest,
      policyPath: actPolicyPath,
    });
    report.watchAct = watchAct;
    if (inboxConsume) report.inboxConsume = inboxConsume;
    report.memory = dutyMemoryReport({ memory: memoryPrepared.memory });
    let saved = null;
    if (validated && !noWrite) {
      try {
        fs.mkdirSync(reportDir, { recursive: true });
        // Same-second rounds must each keep their own audit file (see
        // uniqueReportPath): a retry never erases the earlier round's evidence.
        saved = uniqueReportPath(path.join(reportDir, dutyReportFileName({ duty: plan.duty.id, status, now: runAt })));
        fs.writeFileSync(saved, `${JSON.stringify(report, null, 2)}\n`);
      } catch (err) {
        reportWriteError = String(err?.message ?? err).slice(0, 200);
      }
    }
    // 轮后：报告真的落盘之后才写永忆页（页里要指向 reportPath）。落盘失败 /
    // --no-write / 契约未通过：不写，并在 memory.skipped 里说清是哪一种。
    let writeBack;
    if (saved) {
      try {
        writeBack = await recordRoundMemory({
          prepared: memoryPrepared,
          report: {
            status,
            validated,
            summary: output?.summary ?? "",
            changes: output?.changes ?? [],
            evidence: output?.evidence ?? [],
          },
          reportPath: saved,
          now: runAt,
          ...(memoryFetchImpl !== undefined ? { fetchImpl: memoryFetchImpl } : {}),
        });
      } catch (err) {
        writeBack = {
          written: false,
          page: null,
          skipped: [{ source: "fd-memory", reason: "write-back-failed", detail: String(err?.message ?? err).slice(0, 160) }],
        };
      }
    } else {
      const reason = noWrite
        ? "report-not-persisted:--no-write"
        : reportWriteError
          ? "report-not-persisted:write-failed"
          : "report-not-persisted:not-validated";
      writeBack = { written: false, page: null, skipped: [{ source: "fd-memory", reason }] };
    }
    report.memory = dutyMemoryReport({ memory: memoryPrepared.memory, record: writeBack });
    // 升级闭环：验证通过的 verdict 带 escalate / needsUserDecision 时，投进主理人
    // 收件箱（agent_messages，form=alert，dedupe 同问题）。没落盘报告 / 开关关 /
    // 存储不可达都只记 escalationDelivery，不改判词与退出码。
    let escalationDelivery = null;
    if (validated && escalationNeeded(output)) {
      if (escalation === false) {
        escalationDelivery = { ok: true, queued: false, skipped: "disabled-by-option" };
      } else if (String(env?.STEWARD_ESCALATION ?? "1") === "0") {
        escalationDelivery = { ok: true, queued: false, skipped: "disabled-by-env" };
      } else if (!saved) {
        escalationDelivery = { ok: true, queued: false, skipped: "report-not-persisted" };
      } else {
        escalationDelivery = recordDutyEscalation({
          duty: plan.duty.id,
          output,
          assignee: plan.assignee?.id ?? "planner",
          reportPath: saved,
          taskId: ctx.taskId,
          env,
          now: runAt,
          store: escalationStore,
          sqlitePath: escalationSqlitePath,
        });
      }
      report.escalationDelivery = escalationDelivery;
    }
    // 恢复闭环：healthy 轮自动结案该 duty 遗留升级；issue 轮携带 activeIncidents 时
    // 只结案本轮已不活跃的 incidentKey。不改判词与退出码，结果写进 escalationResolution。
    const canReconcileEscalations = validated && saved && fs.existsSync(saved)
      && escalation !== false && String(env?.STEWARD_ESCALATION ?? "1") !== "0"
      && (
        (status === "healthy" && !escalationNeeded(output))
        || Array.isArray(output?.activeIncidents)
      );
    if (canReconcileEscalations) {
      report.escalationResolution = resolveDutyEscalationsOnHealthy({
        duty: plan.duty.id,
        output,
        env,
        now: runAt,
        store: escalationStore,
        sqlitePath: escalationSqlitePath,
      });
    }
    if (saved) {
      try {
        fs.writeFileSync(saved, `${JSON.stringify(report, null, 2)}\n`);
      } catch (err) {
        report.reportWriteError = String(err?.message ?? err).slice(0, 200);
        reportWriteError = reportWriteError ?? report.reportWriteError;
      }
    }
    if (reportWriteError) report.reportWriteError = reportWriteError;
    // A run with no auditable artifact is NOT a finished round (design:
    // 报告落盘失败 → 任务失败), unless the caller explicitly asked for no write.
    const writeFailed = Boolean(reportWriteError) && !noWrite;
    return {
      exitCode: writeFailed ? DUTY_EXIT_CODES.invalid : exitCode,
      ok: !writeFailed && (exitCode === DUTY_EXIT_CODES.healthy || exitCode === DUTY_EXIT_CODES.issue),
      stage: "done",
      duty: plan.duty.id,
      planned,
      assignee: plan.assignee,
      escalation: plan.escalation,
      harness,
      status,
      validated,
      errors: writeFailed ? [...errors, `REPORT_WRITE_FAILED: ${reportWriteError}`] : errors,
      chatOk: chatOut.ok,
      chatElapsedMs: chatOut.elapsedMs,
      chat: chatOut,
      output,
      watchAct,
      memory: report.memory,
      ...(escalationDelivery ? { escalationDelivery } : {}),
      ...(report.escalationResolution ? { escalationResolution: report.escalationResolution } : {}),
      report: saved,
      reportWriteError,
      reportDir,
      inputSource,
      input,
      workDir: resolvedWorkDir,
      ...(inboxConsume ? { inboxConsume } : {}),
    };
  };

  if (deterministicHealthy) {
    const validation = validateDutyOutput(deterministicHealthy);
    return finish({
      exitCode: validation.ok ? DUTY_EXIT_CODES.healthy : DUTY_EXIT_CODES.invalid,
      status: validation.ok ? deterministicHealthy.status : "invalid",
      validated: validation.ok,
      errors: validation.errors,
      output: deterministicHealthy,
      chat: { ok: true, harness: "metrics-monitor", stopReason: "deterministic-healthy", elapsedMs: 0 },
    });
  }

  // One round deadline covers session startup + prompt turn. A stalled ACP
  // must neither wedge `facet work up` (blocking every later card) nor hold
  // the task lease until the kernel settles it as worker_lost.
  const timeoutMsEffective = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 840_000;
  let roundTimer = null;
  let activeSession = null;
  let rejectDeadline = null;
  const deadline = new Promise((_, reject) => { rejectDeadline = reject; });
  deadline.catch(() => {});
  roundTimer = setTimeout(() => {
    const timeoutErr = new Error(`duty round timed out after ${timeoutMsEffective}ms`);
    timeoutErr.code = "TURN_TIMEOUT";
    timeoutErr.chat = { ok: false, elapsedMs: timeoutMsEffective, error: "TURN_TIMEOUT" };
    try { void Promise.resolve(activeSession?.cancel?.()).catch(() => {}); } catch { /* best-effort cancel */ }
    try { void Promise.resolve(activeSession?.stop?.()).catch(() => {}); } catch { /* best-effort stop */ }
    rejectDeadline?.(timeoutErr);
  }, timeoutMsEffective);
  if (typeof roundTimer.unref === "function") roundTimer.unref();

  let opened = null;
  let turnResult = null;
  try {
    opened = await Promise.race([Promise.resolve().then(() => openSession(ctx)), deadline]);
    const session = opened?.session ?? opened;
    if (!session || typeof session.turn !== "function") {
      return finish({
        exitCode: DUTY_EXIT_CODES.invalid,
        status: "invalid",
        validated: false,
        errors: ["openSession returned no usable ACP session (missing turn())"],
        output: null,
        chat: { ...(opened?.chat ?? {}), ok: false },
      });
    }
    activeSession = session;
    turnResult = await Promise.race([
      Promise.resolve().then(() => session.turn(roundPrompt, { taskId: ctx.taskId })),
      deadline,
    ]);
  } catch (err) {
    return finish({
      exitCode: DUTY_EXIT_CODES.invalid,
      status: "invalid",
      validated: false,
      errors: [`ACP session/turn failed: ${String(err?.message ?? err).slice(0, 360)}`],
      output: null,
      chat: { ...(opened?.chat ?? {}), ...(err?.chat ?? {}), ok: false, error: String(err?.code ?? err?.message ?? err).slice(0, 200) },
    });
  } finally {
    if (roundTimer) clearTimeout(roundTimer);
  }

  const chat = { ...(opened?.chat ?? {}), ...(turnResult?.chat ?? {}) };
  const stopReason = chat.stopReason ?? turnResult?.stopReason ?? null;
  if (stopReason !== null && stopReason !== undefined && stopReason !== "end_turn") {
    return finish({
      exitCode: DUTY_EXIT_CODES.invalid,
      status: "invalid",
      validated: false,
      errors: [`ACP turn ended without a complete answer (stopReason=${String(stopReason)})`],
      output: null,
      chat: { ...chat, stopReason },
    });
  }

  const parsedJson = parseDutyJsonFromText(turnResult?.text ?? "");
  if (!parsedJson.ok) {
    return finish({
      exitCode: DUTY_EXIT_CODES.invalid,
      status: "invalid",
      validated: false,
      errors: [parsedJson.error],
      output: null,
      chat: { ...chat, stopReason },
    });
  }
  const validation = validateDutyOutput(parsedJson.value);
  if (!validation.ok) {
    return finish({
      exitCode: DUTY_EXIT_CODES.invalid,
      status: "invalid",
      validated: false,
      errors: validation.errors,
      output: parsedJson.value,
      chat: { ...chat, stopReason },
    });
  }
  const status = parsedJson.value.status;
  return finish({
    exitCode: DUTY_EXIT_CODES[status] ?? DUTY_EXIT_CODES.invalid,
    status,
    validated: true,
    errors: [],
    output: parsedJson.value,
    chat: { ...chat, stopReason },
  });
}