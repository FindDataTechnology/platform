// scripts/journey-yizuo.mjs — 壹座非技术用户旅程探针 (openspec: yizuo-user-journey).
//
// Skeleton only (tasks 1.1–1.3): opens the live prod entry, asserts the current
// logged-in identity comes from the real ego-browser session, and writes a
// JSON+Markdown report. The four journey steps (2.x) hang off the same
// `steps` array — no new framework.
//
// Run (spawns ego-browser itself):
//   node scripts/journey-yizuo.mjs
//   JOURNEY_EGO_EMAIL=someone@example.com node scripts/journey-yizuo.mjs
//
// Or feed it to ego directly (config is then taken from HOME defaults):
//   ego-browser nodejs < scripts/journey-yizuo.mjs
//
// Exit codes: 0 = identity asserted, 2 = identity mismatch / no live session,
// 1 = script/browser failure.
//
// The file is both an ego script and an importable module: when imported by a
// test, neither the browser run nor the ego spawn executes.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_EXPECTED_EMAIL = "aloadtree@gmail.com";
export const DEFAULT_PROD_URL = "https://platform.finddatatech.cloud";
export const REPORT_SCHEMA = 1;

export class JourneyIdentityError extends Error {
  constructor(message, { expected, actual } = {}) {
    super(message);
    this.name = "JourneyIdentityError";
    this.code = "JOURNEY_IDENTITY_MISMATCH";
    this.expected = expected;
    this.actual = actual;
  }
}

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/** Non-throwing identity gate: `{ok, expected, actual, reason}`. */
export function identityGate(actualEmail, expectedEmail = DEFAULT_EXPECTED_EMAIL) {
  const expected = normalizeEmail(expectedEmail);
  const actual = normalizeEmail(actualEmail);
  if (!actual) return { ok: false, expected, actual: null, reason: "no-live-session" };
  if (actual !== expected) return { ok: false, expected, actual, reason: "email-mismatch" };
  return { ok: true, expected, actual, reason: null };
}

/** Throwing form used by the journey: refuses to enter the journey on mismatch. */
export function assertIdentity(actualEmail, expectedEmail = DEFAULT_EXPECTED_EMAIL) {
  const gate = identityGate(actualEmail, expectedEmail);
  if (!gate.ok) {
    throw new JourneyIdentityError(
      gate.reason === "no-live-session"
        ? `no logged-in identity in the live ego-browser session (expected ${gate.expected})`
        : `logged-in identity ${gate.actual} does not match expected ${gate.expected}`,
      gate,
    );
  }
  return gate;
}

/**
 * One journey step. The shape is the contract later changes read (design D3):
 * `{step, actions, waitMs, errors[], needsExplanation, blocker, evidencePath}`.
 */
export function makeStep({
  step,
  actions = 0,
  waitMs = 0,
  errors = [],
  needsExplanation = null,
  blocker = null,
  evidencePath = null,
} = {}) {
  if (typeof step !== "string" || !step.trim()) throw new Error("step must be a non-empty string");
  return {
    step: step.trim(),
    actions: Number.isFinite(actions) ? actions : 0,
    waitMs: Number.isFinite(waitMs) ? Math.max(0, Math.round(waitMs)) : 0,
    errors: Array.isArray(errors) ? errors.map(String) : [String(errors)],
    needsExplanation: needsExplanation ?? null,
    blocker: blocker ?? null,
    evidencePath: evidencePath ?? null,
  };
}

/** Build the machine-readable report; `firstBlocker` is the first step with a blocker. */
export function buildReport({ steps = [], expectedEmail, actualEmail, prodUrl, startedAt, finishedAt } = {}) {
  const normalized = steps.map((s) => (s && typeof s === "object" && "step" in s ? makeStep(s) : s));
  const firstBlocker = normalized.find((s) => s?.blocker) ?? null;
  return {
    schema: REPORT_SCHEMA,
    change: "yizuo-user-journey",
    prodUrl: prodUrl ?? null,
    identity: {
      expected: normalizeEmail(expectedEmail) || null,
      actual: normalizeEmail(actualEmail) || null,
    },
    startedAt: startedAt ?? null,
    finishedAt: finishedAt ?? null,
    firstBlocker,
    steps: normalized,
  };
}

function renderMarkdown(report) {
  const err = (s) => (s.errors.length ? s.errors.join("; ").replace(/\|/g, "\\|") : "—");
  const lines = [
    "# 壹座用户旅程探针报告",
    "",
    `- 环境：${report.prodUrl ?? "—"}`,
    `- 身份：expected=${report.identity.expected ?? "—"} actual=${report.identity.actual ?? "—"}`,
    `- 开始：${report.startedAt ?? "—"}  结束：${report.finishedAt ?? "—"}`,
    "",
    "| 步骤 | 操作数 | 等待(ms) | 可见错误 | 需人工解释 | 断点 | 证据 |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const s of report.steps) {
    lines.push(
      `| ${s.step} | ${s.actions} | ${s.waitMs} | ${err(s)} | ${s.needsExplanation ?? "—"} | ${s.blocker ?? "—"} | ${s.evidencePath ?? "—"} |`,
    );
  }
  lines.push("", "## 首个断点", "");
  if (report.firstBlocker) {
    const b = report.firstBlocker;
    lines.push(`- 步骤：${b.step}`, `- 原因：${b.blocker}`, `- 需人工解释：${b.needsExplanation ?? "—"}`);
    if (b.errors.length) lines.push(`- 错误：${b.errors.join("; ")}`);
    if (b.evidencePath) lines.push(`- 证据：${b.evidencePath}`);
  } else {
    lines.push("无。");
  }
  return `${lines.join("\n")}\n`;
}

/** Write report.json + report.md in one run directory, with an evidence dir beside them. */
export function writeReport({ outDir, report }) {
  if (!outDir) throw new Error("outDir is required");
  const evidenceDir = path.join(outDir, "evidence");
  mkdirSync(evidenceDir, { recursive: true });
  const jsonPath = path.join(outDir, "report.json");
  const mdPath = path.join(outDir, "report.md");
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(mdPath, renderMarkdown(report));
  return { jsonPath, mdPath, evidenceDir };
}

function timestampForDir() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function configFromEnv() {
  return {
    prodUrl: DEFAULT_PROD_URL,
    expectedEmail: process.env.JOURNEY_EGO_EMAIL || DEFAULT_EXPECTED_EMAIL,
    outDir:
      process.env.JOURNEY_OUT_DIR ||
      path.join(homedir(), "yizuo-journey-runs", timestampForDir()),
    navTimeoutMs: 60_000,
    spaceName: "yizuo user journey probe",
  };
}

function errorText(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

// ── ego-browser branch ───────────────────────────────────────────────────────
async function runJourney() {
  const config = globalThis.JOURNEY_CONFIG ?? configFromEnv();
  const outDir = config.outDir;
  const startedAt = new Date().toISOString();
  const evidenceDir = path.join(outDir, "evidence");
  mkdirSync(evidenceDir, { recursive: true });

  const steps = [];
  let actualEmail = null;
  let gate = { ok: false, reason: "not-run" };
  let task = null;
  let exitCode = 0;

  try {
    task = await taskSpace(config.spaceName);
    const page = task.page("p1");

    const t0 = Date.now();
    let errors = [];
    let evidencePath = null;
    try {
      await page.goto(config.prodUrl, { waitUntil: "domcontentloaded", timeout: config.navTimeoutMs });
      actualEmail = await page.evaluate(async () => {
        const res = await fetch("/api/auth/me", { credentials: "include" });
        if (!res.ok) return { error: `HTTP ${res.status}` };
        return res.json();
      }).then((me) => me?.email ?? null);
      evidencePath = await page
        .screenshot({ path: path.join(evidenceDir, "step-0-entry.png") })
        .catch(() => null);
    } catch (error) {
      errors = [errorText(error)];
    }
    const waitMs = Date.now() - t0;

    gate = identityGate(actualEmail, config.expectedEmail);
    if (!gate.ok) exitCode = 2;
    steps.push(
      makeStep({
        step: "0-entry+identity",
        actions: 2,
        waitMs,
        errors,
        needsExplanation: gate.ok ? null : "登录态不是期望的主账号；先手动登录后再跑探针。",
        blocker: gate.ok ? null : gate.reason,
        evidencePath,
      }),
    );
  } catch (error) {
    steps.push(
      makeStep({
        step: "0-entry+identity",
        actions: 0,
        errors: [errorText(error)],
        needsExplanation: "探针无法启动浏览器或打开生产入口。",
        blocker: "probe-bootstrap-failed",
      }),
    );
    exitCode = 1;
  } finally {
    const report = buildReport({
      steps,
      expectedEmail: config.expectedEmail,
      actualEmail,
      prodUrl: config.prodUrl,
      startedAt,
      finishedAt: new Date().toISOString(),
    });
    const written = writeReport({ outDir, report });
    console.log(
      JSON.stringify(
        {
          ok: exitCode === 0,
          identity: report.identity,
          firstBlocker: report.firstBlocker?.blocker ?? null,
          report: written.jsonPath,
          markdown: written.mdPath,
          evidenceDir: written.evidenceDir,
        },
        null,
        2,
      ),
    );
    // A probe run owns its space; close it even when the guard refuses.
    await task?.finish({ keep: [] }).catch(() => {});
  }
  process.exit(exitCode);
}

// ── Node launcher branch ─────────────────────────────────────────────────────
async function launchEgo() {
  const self = fileURLToPath(import.meta.url);
  const repo = path.dirname(path.dirname(self));
  const config = {
    ...configFromEnv(),
    outDir:
      process.env.JOURNEY_OUT_DIR ||
      path.join(repo, "openspec", "changes", "yizuo-user-journey", "runs", timestampForDir()),
  };
  const source = readFileSync(self, "utf8");
  const payload = `globalThis.JOURNEY_CONFIG = ${JSON.stringify(config)};\n${source}`;
  const child = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "inherit", "inherit"] });
  child.on("error", (error) => {
    console.error(`journey-yizuo: cannot launch ego-browser: ${errorText(error)}`);
    process.exitCode = 1;
  });
  child.stdin.on("error", () => {}); // the child exiting early is reported via `exit`
  child.stdin.end(payload);
  const code = await new Promise((resolve) => child.on("exit", resolve));
  if (code !== 0) process.exitCode = code ?? 1;
}

const isEgo = typeof globalThis.taskSpace === "function";
const isDirect =
  !isEgo &&
  Boolean(process.argv[1]) &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isEgo) await runJourney();
else if (isDirect) await launchEgo();
