// ── Goal Loop L4 deployment runner (goal-loop-deployment/1) ────────────────
//
// After CI green, a goal that declared a staging deployment block runs:
//
//   staging command → independent health proof (exact SHA) → optional canary
//   command at percent → canary health proof → optional promote → health
//
// Any failure triggers the configured rollback command and returns a failed
// record; the pure core then parks the round as paused/deployment_failed.
// Production rollout is intentionally impossible here: the contract only
// accepts environment=staging, and promotion is bounded to the staging canary
// target (production remains L5 policy).
//
// The deploy command receives FACET_DEPLOY_SHA / FACET_DEPLOY_PHASE /
// FACET_DEPLOY_CANARY_PERCENT (plus goal/round ids) and must be idempotent per
// (sha, phase). Health is an independent gate: HTTP health must return the
// configured field equal to the exact SHA (e.g. buildSha), or a health command
// must exit 0 with FACET_DEPLOY_EXPECTED_SHA in its environment.

export const GOAL_LOOP_DEPLOYMENT_SCHEMA = "goal-loop-deployment/1";

function iso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function truncate(text, max = 2000) {
  const s = String(text ?? "");
  return s.length > max ? s.slice(-max) : s;
}

function readField(value, dotted) {
  if (!value || typeof value !== "object") return undefined;
  let cur = value;
  for (const part of String(dotted ?? "").split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

function defaultWait(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(1, Number(ms) || 1)));
}

function deployEnv(baseEnv, ctx, phase, percent, extra = {}) {
  const env = { ...(baseEnv ?? process.env) };
  env.FACET_DEPLOY_SHA = ctx.sha;
  env.FACET_DEPLOY_EXPECTED_SHA = ctx.sha;
  env.FACET_DEPLOY_ENV = ctx.deployment.environment;
  env.FACET_DEPLOY_PHASE = phase;
  env.FACET_DEPLOY_CANARY_PERCENT = String(percent ?? 0);
  if (ctx.goalId) env.FACET_DEPLOY_GOAL_ID = ctx.goalId;
  if (ctx.roundId) env.FACET_DEPLOY_ROUND_ID = ctx.roundId;
  if (ctx.candidateId) env.FACET_DEPLOY_CANDIDATE_ID = ctx.candidateId;
  if (ctx.taskId) env.FACET_DEPLOY_TASK_ID = ctx.taskId;
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null) env[key] = String(value);
  }
  return env;
}

async function safeRun(runCommand, command, options) {
  const started = Date.now();
  try {
    const raw = await runCommand(command, options);
    return {
      ok: Boolean(raw?.ok),
      exitCode: Number.isFinite(Number(raw?.exitCode)) ? Number(raw.exitCode) : null,
      signal: raw?.signal ?? null,
      timedOut: Boolean(raw?.timedOut),
      error: raw?.error ?? null,
      outputTail: truncate(raw?.outputTail ?? "", 2000),
      durationMs: Number.isFinite(Number(raw?.durationMs)) ? Number(raw.durationMs) : Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      exitCode: null,
      signal: null,
      timedOut: false,
      error: err?.message ?? String(err),
      outputTail: "",
      durationMs: Date.now() - started,
    };
  }
}

async function runCommandPhase({ record, name, phase, command, percent, timeoutMs, ctx }) {
  const started = Date.now();
  const raw = await safeRun(ctx.runCommand, command, {
    cwd: ctx.cwd,
    timeoutMs,
    env: deployEnv(ctx.env, ctx, phase, percent),
  });
  const entry = {
    name,
    phase,
    percent,
    command,
    ok: raw.ok,
    exitCode: raw.exitCode,
    signal: raw.signal,
    timedOut: raw.timedOut,
    error: raw.error,
    outputTail: raw.outputTail,
    durationMs: raw.durationMs,
    startedAt: iso(started),
    finishedAt: iso(Date.now()),
  };
  record.phases.push(entry);
  return entry;
}

async function fetchJson(fetchImpl, url, timeoutMs) {
  if (typeof fetchImpl !== "function") {
    return { ok: false, status: null, body: null, error: "fetch_unavailable" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(50, timeoutMs));
  try {
    const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: controller.signal });
    let text = "";
    let body = null;
    if (typeof res?.text === "function") {
      text = await res.text();
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
    } else if (typeof res?.json === "function") {
      try {
        body = await res.json();
      } catch {
        body = null;
      }
    }
    return { ok: Boolean(res?.ok), status: Number.isFinite(Number(res?.status)) ? Number(res.status) : null, body, error: null };
  } catch (err) {
    return { ok: false, status: null, body: null, error: err?.name === "AbortError" ? "timeout" : (err?.message ?? String(err)) };
  } finally {
    clearTimeout(timer);
  }
}

function healthSpecFor(deployment, canary) {
  const fallbackShaField = deployment.healthShaField || "buildSha";
  if (canary && (canary.healthUrl || canary.healthCommand)) {
    return {
      healthUrl: canary.healthUrl,
      healthCommand: canary.healthCommand,
      healthShaField: canary.healthShaField || fallbackShaField,
    };
  }
  return {
    healthUrl: deployment.healthUrl,
    healthCommand: deployment.healthCommand,
    healthShaField: fallbackShaField,
  };
}

async function checkHealthSpec({ ctx, spec, phase, percent }) {
  const checks = [];
  if (spec.healthUrl) {
    const deadline = Date.now() + ctx.deployment.healthTimeoutMs;
    let attempts = 0;
    let last = null;
    do {
      attempts += 1;
      const remaining = Math.max(50, deadline - Date.now());
      const res = await fetchJson(ctx.fetchImpl, spec.healthUrl, Math.min(5000, remaining));
      const observedRaw = res.body ? readField(res.body, spec.healthShaField) : undefined;
      const observedSha = observedRaw === undefined || observedRaw === null ? null : String(observedRaw);
      const matched = observedSha !== null && observedSha === String(ctx.sha);
      const bodyOk = !res.body || res.body.ok !== false;
      last = {
        type: "http",
        url: spec.healthUrl,
        field: spec.healthShaField,
        expectedSha: ctx.sha,
        status: res.status,
        httpOk: res.ok,
        observedSha,
        matched,
        error: res.error,
      };
      if (res.ok && bodyOk && matched) {
        checks.push({ ...last, ok: true, attempts });
        last = null;
        break;
      }
      if (Date.now() >= deadline) break;
      await ctx.wait(Math.max(1, Math.min(ctx.pollMs, deadline - Date.now())));
    } while (Date.now() < deadline);
    if (last) {
      const msg = last.error
        ? last.error
        : `health not ready within ${ctx.deployment.healthTimeoutMs}ms (expected ${spec.healthShaField}=${ctx.sha}, observed=${last.observedSha ?? "null"})`;
      checks.push({ ...last, ok: false, attempts, error: msg });
      return { ok: false, checks };
    }
  }
  if (spec.healthCommand) {
    const raw = await safeRun(ctx.runCommand, spec.healthCommand, {
      cwd: ctx.cwd,
      timeoutMs: ctx.deployment.healthTimeoutMs,
      env: deployEnv(ctx.env, ctx, phase, percent),
    });
    const check = {
      type: "command",
      command: spec.healthCommand,
      ok: raw.ok,
      exitCode: raw.exitCode,
      timedOut: raw.timedOut,
      error: raw.error,
      outputTail: raw.outputTail,
      durationMs: raw.durationMs,
    };
    checks.push(check);
    if (!check.ok) return { ok: false, checks };
  }
  return { ok: checks.length > 0, checks };
}

function summarizeHealthFailure(health) {
  const failed = (health?.checks ?? []).find((c) => !c.ok);
  if (!failed) return "health check failed";
  if (failed.type === "http") return failed.error || `health check failed (status=${failed.status ?? "?"})`;
  return failed.error || `health command failed (exit ${failed.exitCode ?? "?"}${failed.timedOut ? ", timeout" : ""})`;
}

export async function runGoalDeployment({
  deployment,
  sha,
  taskId = null,
  goalId = null,
  roundId = null,
  candidateId = null,
  runCommand,
  fetchImpl = globalThis.fetch,
  env = process.env,
  cwd = process.cwd(),
  wait = defaultWait,
  pollMs = 1000,
} = {}) {
  const started = Date.now();
  const record = {
    schema: GOAL_LOOP_DEPLOYMENT_SCHEMA,
    environment: deployment?.environment ?? null,
    sha: sha ?? null,
    taskId: taskId ?? null,
    goalId: goalId ?? null,
    roundId: roundId ?? null,
    candidateId: candidateId ?? null,
    status: "failed",
    reason: null,
    error: null,
    phases: [],
    canary: deployment?.canary
      ? { enabled: true, percent: deployment.canary.percent, active: false, promoted: false }
      : null,
    rollback: null,
    startedAt: iso(started),
    finishedAt: null,
    durationMs: null,
  };
  const finish = (status, reason, error) => {
    record.status = status;
    record.reason = reason ?? null;
    record.error = error ?? null;
    record.finishedAt = iso(Date.now());
    record.durationMs = Date.now() - started;
    return record;
  };
  if (!deployment || !nonEmpty(sha)) {
    return finish("failed", "missing_deployment_or_sha", "deployment config or exact sha missing");
  }
  const ctx = { deployment, sha: String(sha), runCommand, fetchImpl, env, cwd, wait, pollMs, taskId, goalId, roundId, candidateId };

  const attemptRollback = async (failedPhase, command) => {
    if (!command) {
      record.rollback = { attempted: false, ok: false, reason: "no_rollback_command" };
      return;
    }
    const rollbackStarted = Date.now();
    const raw = await safeRun(runCommand, command, {
      cwd,
      timeoutMs: deployment.timeoutMs,
      env: deployEnv(env, ctx, "rollback", 0, { FACET_DEPLOY_FAILED_PHASE: failedPhase }),
    });
    record.rollback = {
      attempted: true,
      ok: raw.ok,
      command,
      failedPhase,
      exitCode: raw.exitCode,
      timedOut: raw.timedOut,
      error: raw.error,
      outputTail: raw.outputTail,
      durationMs: raw.durationMs,
      startedAt: iso(rollbackStarted),
      finishedAt: iso(Date.now()),
    };
  };

  // 1) staging deploy + independent health proof bound to the exact SHA.
  const staging = await runCommandPhase({
    record,
    name: "staging",
    phase: "staging",
    command: deployment.deployCommand,
    percent: 0,
    timeoutMs: deployment.timeoutMs,
    ctx,
  });
  if (!staging.ok) {
    await attemptRollback("staging_deploy", deployment.rollbackCommand);
    return finish("failed", staging.timedOut ? "staging_deploy_timeout" : "staging_deploy_failed", staging.error || `staging deploy exited ${staging.exitCode ?? "?"}`);
  }
  const stagingHealth = await checkHealthSpec({ ctx, spec: healthSpecFor(deployment, null), phase: "staging", percent: 0 });
  staging.health = stagingHealth;
  if (!stagingHealth.ok) {
    await attemptRollback("staging_health", deployment.rollbackCommand);
    return finish("failed", "staging_health_failed", summarizeHealthFailure(stagingHealth));
  }
  if (!deployment.canary) {
    return finish("green", "staging_deployed", null);
  }

  // 2) bounded canary: deploy at percent, prove health, optionally promote
  // within the staging canary target. Production remains out of scope.
  const canary = deployment.canary;
  const canaryCommand = canary.deployCommand || deployment.deployCommand;
  const canaryRollback = canary.rollbackCommand || deployment.rollbackCommand;
  const canaryPhase = await runCommandPhase({
    record,
    name: "canary",
    phase: "canary",
    command: canaryCommand,
    percent: canary.percent,
    timeoutMs: deployment.timeoutMs,
    ctx,
  });
  if (!canaryPhase.ok) {
    await attemptRollback("canary_deploy", canaryRollback);
    return finish("failed", canaryPhase.timedOut ? "canary_deploy_timeout" : "canary_deploy_failed", canaryPhase.error || `canary deploy exited ${canaryPhase.exitCode ?? "?"}`);
  }
  const canaryHealth = await checkHealthSpec({ ctx, spec: healthSpecFor(deployment, canary), phase: "canary", percent: canary.percent });
  canaryPhase.health = canaryHealth;
  if (!canaryHealth.ok) {
    await attemptRollback("canary_health", canaryRollback);
    return finish("failed", "canary_health_failed", summarizeHealthFailure(canaryHealth));
  }
  record.canary.active = true;
  if (!canary.promoteCommand) {
    return finish("green", "staging_canary_active", null);
  }

  const promote = await runCommandPhase({
    record,
    name: "promote",
    phase: "promote",
    command: canary.promoteCommand,
    percent: 100,
    timeoutMs: deployment.timeoutMs,
    ctx,
  });
  if (!promote.ok) {
    await attemptRollback("canary_promote", canaryRollback);
    return finish("failed", promote.timedOut ? "canary_promote_timeout" : "canary_promote_failed", promote.error || `canary promote exited ${promote.exitCode ?? "?"}`);
  }
  const promoteHealth = await checkHealthSpec({ ctx, spec: healthSpecFor(deployment, canary), phase: "promote", percent: 100 });
  promote.health = promoteHealth;
  if (!promoteHealth.ok) {
    await attemptRollback("canary_promote_health", canaryRollback);
    return finish("failed", "canary_promote_health_failed", summarizeHealthFailure(promoteHealth));
  }
  record.canary.promoted = true;
  return finish("green", "staging_canary_promoted", null);
}
