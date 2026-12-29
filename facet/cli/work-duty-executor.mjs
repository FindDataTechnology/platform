// ── facet work: 主理人团队 pack+role 值守执行器 ─────────────────────────────
// openspec: facet-work-duty-executor (plan task 1.2)
//
// 卡契约：requires.kinds=["harness"] + requires.capabilities=["steward-duty"]，
// input.duty 可以是字符串 `tide-watch|tide-diagnose`，或对象
// `{duty, pack?, harness?, fixture?, timeoutMs?, unavailable?, act?}`。
// `act:true` 只是运行门：仍受 act-policy.json（能力/策略/白名单）约束，默认 false 只读。
//
// 这个执行器不复制任何值守逻辑：采集 / `planDutyRun` 选岗 / duty prompt /
// JSON 契约校验 / 报告落盘全在 `lib/steward-duty-workflow.js::runStewardDutyRound`
// ——`scripts/steward-duty-run.mjs` 与它共用同一份实现，两套 prompt/契约不可能
// 漂移。这里只做四件宿主该做的事：
//   1. 从卡里读 duty 输入（缺失/未知 → 在开会话前失败）；
//   2. 读 pack manifest（读不到 = 配置错误，也不开会话）；
//   3. 用 `openWorkHarnessSession`（同一个工厂，不新造 ACP 客户端）开一个带
//      pack persona + mcpServers 的真实 ACP 会话；
//   4. 把一轮结果翻成 kernel 的 `{success,output,facts,evidence,error}` 回执。
//
// 成功只由「会话正常结束 + 契约通过」判定：`healthy`/`issue` → success（issue
// 的 verdict 与 escalate 原样入证据），`unknown` / 契约破坏 / 会话错误 /
// NO_ELIGIBLE_ROLE / 报告落盘失败 → `success:false`，绝不把 unknown 当 pass。
//
// 纯逻辑（duty 规格归一化 / manifest 读取 / 回执拼装）都导出为可测函数，
// 会话由 `openSession` 注入，测试不连真网络/真模型。

import fs from "node:fs";
import path from "node:path";
import { assertExecutor, workError } from "../../packages/facet-kernel/src/work.js";
import { STEWARD_DUTIES } from "../../lib/steward-team-duty.js";
import { DUTY_REPORT_SCHEMA, runStewardDutyRound } from "../../lib/steward-duty-workflow.js";
import { openWorkHarnessSession } from "./work-session.mjs";

export const STEWARD_DUTY_CAPABILITY = "steward-duty";
export const STEWARD_DUTY_EXECUTOR_NAME = "steward-duty";
export const DEFAULT_STEWARD_PACK = "packs/facet-steward-team/manifest.json";
export const DEFAULT_DUTY_HARNESS = "doubao";
const DEFAULT_DUTY_TIMEOUT_MS = 840_000;

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function trimmedString(v) {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * Normalize `card.input.duty` into one duty spec. PURE.
 *
 * Returns `{ok:true, duty, packRef, packPath, harness, fixture, fixturePath,
 * unavailable, timeoutMs}` or `{ok:false, error:{code,message}}`. A card with no
 * `input.duty` is REFUSED here — the shared round defaults to tide-watch, and
 * inheriting a duty by omission would run the wrong job silently.
 */
export function normalizeDutySpec(input = {}, { cwd = process.cwd() } = {}) {
  const raw = isObj(input) ? input.duty : null;
  const spec = typeof raw === "string" ? { duty: raw } : isObj(raw) ? raw : {};
  const duty = trimmedString(spec.duty);
  if (!duty) {
    return {
      ok: false,
      error: {
        code: "MISSING_DUTY",
        message: `duty card needs input.duty ('${Object.keys(STEWARD_DUTIES).join("'|'")}' or {duty,...})`,
      },
    };
  }
  if (!STEWARD_DUTIES[duty]) {
    return {
      ok: false,
      error: {
        code: "UNKNOWN_DUTY",
        message: `unknown duty '${duty}'; known: ${Object.keys(STEWARD_DUTIES).join(", ")}`,
      },
    };
  }
  const packRef = trimmedString(spec.pack) ?? trimmedString(input?.pack) ?? DEFAULT_STEWARD_PACK;
  const harness = trimmedString(spec.harness) ?? trimmedString(input?.harness);
  const fixture = isObj(spec.fixture) ? spec.fixture : null;
  const fixturePath = typeof spec.fixture === "string" && spec.fixture.trim()
    ? path.resolve(cwd, spec.fixture.trim())
    : null;
  const timeoutRaw = Number(spec.timeoutMs);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : DEFAULT_DUTY_TIMEOUT_MS;
  const unavailable = Array.isArray(spec.unavailable)
    ? spec.unavailable.map((x) => String(x ?? "").trim()).filter(Boolean)
    : [];
  // openspec: steward-watch-act — 运行门必须显式 true；字符串/缺省都算关闭。
  const act = spec.act === true || input?.act === true;
  return {
    ok: true,
    duty,
    packRef,
    packPath: path.resolve(cwd, packRef),
    harness,
    fixture,
    fixturePath,
    unavailable,
    timeoutMs,
    act,
  };
}

/** Read the pack manifest off disk. A broken pack settles BEFORE any session. */
export function readDutyPackManifest(packPath) {
  let text;
  try {
    text = fs.readFileSync(packPath, "utf8");
  } catch (err) {
    return {
      ok: false,
      error: { code: "MANIFEST_UNREADABLE", message: `${packPath}: ${String(err?.message ?? err).slice(0, 200)}` },
    };
  }
  try {
    return { ok: true, manifest: JSON.parse(text) };
  } catch (err) {
    return {
      ok: false,
      error: { code: "MANIFEST_UNREADABLE", message: `${packPath}: not valid JSON (${String(err?.message ?? err).slice(0, 200)})` },
    };
  }
}

/**
 * `resolvePack` accepts BOTH a manifest.json path and a directory holding one,
 * and the duty card must read the same pack the ACP session will load. Map the
 * ref onto the manifest FILE; a ref that is neither (missing/registry id) is
 * passed through so the read fails loudly instead of being guessed at.
 */
export function manifestPathFor(packPath) {
  try {
    if (fs.statSync(packPath).isDirectory()) return path.join(packPath, "manifest.json");
  } catch { /* not stat-able: hand it to the reader so the error names the ref */ }
  return packPath;
}

function roundErrorText(result) {
  const err = result?.error;
  if (isObj(err) && err.code) return `${err.code}: ${String(err.message ?? "").trim()}`.trim();
  if (typeof err === "string" && err) return err;
  const errors = Array.isArray(result?.errors) ? result.errors.filter((e) => typeof e === "string" && e) : [];
  if (errors.length > 0) return errors.join("; ");
  return null;
}

/**
 * Translate one `runStewardDutyRound` body into the kernel executor draft.
 * Pure: it reads nothing and writes nothing — the round already wrote the
 * report; this only decides what counts as success and what the evidence says.
 *
 * The four audit fields the design names (`validated`, `assignee`, `verdict`,
 * `reportPath`) ride BOTH the kernel `facts` and the draft top level, so a
 * reader of the persisted evidence record cannot miss them.
 */
export function draftFromRound(result, { duty = null, packPath = null, manifestId = null } = {}) {
  const status = typeof result?.status === "string" ? result.status : null;
  const verdict = isObj(result?.output) ? result.output : null;
  const assignee = result?.assignee ?? result?.planned?.assignee ?? null;
  const validated = result?.validated === true;
  const reportPath = typeof result?.report === "string" && result.report ? result.report : null;
  const success = result?.stage === "done"
    && result?.ok === true
    && (status === "healthy" || status === "issue");
  const failure = success
    ? null
    : (roundErrorText(result)
      ?? `duty round did not settle as a success (stage=${result?.stage ?? "?"}, status=${status ?? "?"})`);
  const summary = typeof verdict?.summary === "string" ? verdict.summary : "";
  const draft = {
    success,
    output: verdict ? `[${status}] ${summary}` : "",
    facts: {
      duty,
      status,
      assignee: assignee?.id ?? null,
      assigneeName: assignee?.name ?? null,
      validated,
      reportPath,
      verdictStatus: status,
      watchAct: result?.watchAct ?? null,
      escalate: verdict?.escalate ?? null,
      needsUserDecision: verdict?.needsUserDecision ?? null,
      harness: result?.harness ?? null,
      packId: manifestId ?? null,
      exitCode: result?.exitCode ?? null,
      stage: result?.stage ?? null,
    },
    evidence: {
      validated,
      duty,
      status,
      assignee,
      verdict,
      reportPath,
      watchAct: result?.watchAct ?? null,
      reportSchema: reportPath ? DUTY_REPORT_SCHEMA : null,
      stage: result?.stage ?? null,
      exitCode: result?.exitCode ?? null,
      errors: Array.isArray(result?.errors) ? result.errors : [],
      pack: { path: packPath, id: manifestId ?? null },
      harness: result?.harness ?? null,
      inputSource: result?.inputSource ?? null,
    },
    // design step 8: the receipt carries validated / assignee / verdict / reportPath
    // at one level as well, so the persisted record speaks for itself.
    validated,
    reportPath,
    assignee,
    verdict,
  };
  if (failure) draft.error = failure;
  return draft;
}

/** A draft for a failure that never reached the round (bad duty, broken pack…). */
export function failureDraft(error, { stage = null, packPath = null, duty = null } = {}) {
  const message = `${error?.code ?? "DUTY_FAILED"}: ${String(error?.message ?? "").trim()}`.trim();
  return {
    success: false,
    output: "",
    error: message,
    facts: {
      duty,
      status: null,
      validated: false,
      reportPath: null,
      stage,
      packId: null,
    },
    evidence: {
      validated: false,
      duty,
      status: null,
      stage,
      packPath,
      errors: [message],
    },
    validated: false,
    reportPath: null,
    assignee: null,
    verdict: null,
  };
}

/**
 * The ACP seam: one real ACP session through the SAME factory `facet chat` /
 * plain harness cards use (`openWorkHarnessSession`), carrying the pack on
 * `opts.pack` and the resolved role on `opts.agent`. The session is stopped
 * once its one turn resolves — the round only needs the answer text.
 */
async function openDutyHarnessSession(ctx, { env = process.env, packTools = null, acp = null, config = null, base = null, explicitHarness = null, workStore = null, workSpace = null, workNode = null, workSurface = "facet.duty" } = {}) {
  const opened = await openWorkHarnessSession(ctx?.task ?? null, {
    // Carry the round's env (including any steward role-token patch prepared
    // for the assigned role) into the ACP session so obligation rows and the
    // pre-turn recall point at the same memory store and identity.
    env: { ...(env ?? {}), ...(ctx?.env ?? {}) },
    cwd: ctx?.workDir ?? null,
    cliHarness: explicitHarness,
    pack: ctx?.packPath ?? null,
    agent: ctx?.planned?.assignee?.id ?? null,
    // `acp` is the CLI's helper bundle: without it work-session would import
    // facet.js back while facet.js is mid-evaluation (deadlock). `packTools`
    // rides the same object (resolvePack/preparePackTurn/packMcpPlan).
    ...(acp ? { acp } : {}),
    ...(packTools ? { packTools } : {}),
    ...(config ? { config } : {}),
    ...(base ? { base } : {}),
    ...(workStore ? { workStore } : {}),
    ...(workSpace ? { workSpace } : {}),
    ...(workNode ? { workNode } : {}),
    workSurface,
  });
  if (!opened || !opened.session) {
    throw workError("NO_EXECUTOR", `no ACP session opened for duty '${ctx?.duty ?? "?"}'`);
  }
  const promptPrefix = typeof opened.promptPrefix === "string" && opened.promptPrefix.trim()
    ? opened.promptPrefix
    : "";
  // Expose cancel/stop on the wrapper so the workflow's round deadline can
  // actually tear down the underlying ACP process. Without these forwards a
  // timed-out round returned invalid while the native ACP child kept running.
  let stopped = false;
  const stopOnce = async () => {
    if (stopped) return;
    stopped = true;
    if (typeof opened.session.stop === "function") {
      try { await opened.session.stop(); } catch { /* stop failures never rewrite the verdict */ }
    }
  };
  const session = {
    async turn(prompt, options) {
      try {
        const effectivePrompt = promptPrefix ? `${promptPrefix}\n\n---\n\n${prompt}` : prompt;
        return await opened.session.turn(effectivePrompt, options);
      } finally {
        await stopOnce();
      }
    },
    cancel(...args) {
      try { return opened.session.cancel?.(...args); } catch { return undefined; }
    },
    stop() {
      return stopOnce();
    },
  };
  return {
    session,
    chat: {
      ok: true,
      harness: opened.harness ?? null,
      pack: opened.pack?.id ?? null,
      mcp: opened.mcp ?? null,
    },
  };
}

/**
 * `require.kinds=["harness"]`, `capabilities=["steward-duty"]` 的内建执行器。
 * `openSession` 可注入（测试用它断言「非法 duty / 无合规岗位」时 0 次调用）；
 * 不注入时走 `openWorkHarnessSession` + pack/role 上下文。
 */
export function createStewardDutyExecutor({
  name = STEWARD_DUTY_EXECUTOR_NAME,
  capabilities = [STEWARD_DUTY_CAPABILITY],
  openSession = null,
  env = process.env,
  cwd = null,
  packTools = null,
  acp = null,
  config = null,
  base = null,
  home = null,
  workStore = null,
  workSpace = null,
  workNode = null,
  workSurface = "facet.duty",
} = {}) {
  const defaultEnv = env ?? process.env;
  const injected = typeof openSession === "function" ? openSession : null;

  return assertExecutor({
    name,
    kind: "harness",
    capabilities,
    async execute(task) {
      const input = isObj(task?.card?.input) ? task.card.input : {};
      const cardCwd = trimmedString(input.cwd);
      if (cardCwd && !path.isAbsolute(cardCwd)) {
        return failureDraft(
          { code: "INVALID_CWD", message: `card input.cwd must be an absolute path (got '${cardCwd}')` },
          { stage: "args" },
        );
      }
      const specCwd = cardCwd ?? (trimmedString(cwd) ?? process.cwd());
      const norm = normalizeDutySpec(input, { cwd: specCwd });
      if (!norm.ok) return failureDraft(norm.error, { stage: "args" });

      const loaded = readDutyPackManifest(manifestPathFor(norm.packPath));
      if (!loaded.ok) {
        return failureDraft(loaded.error, { stage: "manifest", packPath: norm.packPath, duty: norm.duty });
      }
      const manifest = loaded.manifest;
      if (!isObj(manifest) || !Array.isArray(manifest.agents) || manifest.agents.length === 0) {
        return failureDraft(
          { code: "INVALID_MANIFEST", message: `${norm.packPath}: pack manifest has no agents[] to assign a duty to` },
          { stage: "manifest", packPath: norm.packPath, duty: norm.duty },
        );
      }

      const roundOpen = injected ?? ((ctx) => openDutyHarnessSession(ctx, {
        env: defaultEnv,
        packTools,
        acp,
        config,
        base,
        explicitHarness: norm.harness,
        workStore,
        workSpace,
        workNode,
        workSurface,
      }));

      let result;
      try {
        result = await runStewardDutyRound({
          duty: norm.duty,
          manifest,
          fixture: norm.fixture,
          fixturePath: norm.fixturePath,
          unavailable: norm.unavailable,
          harness: norm.harness ?? DEFAULT_DUTY_HARNESS,
          packPath: norm.packPath,
          packId: manifest.id ?? null,
          taskId: task?.id ?? null,
          task,
          timeoutMs: norm.timeoutMs,
          act: norm.act,
          env: defaultEnv,
          repoRoot: specCwd,
          ...(trimmedString(home) ? { home: trimmedString(home) } : {}),
          openSession: roundOpen,
        });
      } catch (err) {
        // An escaped throw is a FAILED round, never a silent pass.
        return failureDraft(
          { code: "DUTY_ROUND_THREW", message: String(err?.message ?? err).slice(0, 400) },
          { stage: "round", packPath: norm.packPath, duty: norm.duty },
        );
      }

      return draftFromRound(result, { duty: norm.duty, packPath: norm.packPath, manifestId: manifest.id ?? null });
    },
  });
}
