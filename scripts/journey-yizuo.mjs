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
 * Task 2.5: a blocker is only acceptable once its step records whether a
 * non-technical user can continue without documentation. Raised from
 * makeStep/buildReport so an unexplained breakpoint can never reach a report.
 */
export class JourneyExplanationError extends Error {
  constructor(step, blocker) {
    super(
      `step "${step}" hit blocker "${blocker}" without needsExplanation — ` +
        "record whether a non-technical user can continue without reading docs",
    );
    this.name = "JourneyExplanationError";
    this.code = "JOURNEY_EXPLANATION_MISSING";
    this.step = step;
    this.blocker = blocker;
  }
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
  const explanation = typeof needsExplanation === "string" ? needsExplanation.trim() : "";
  if (blocker && !explanation) throw new JourneyExplanationError(step.trim(), String(blocker));
  return {
    step: step.trim(),
    actions: Number.isFinite(actions) ? actions : 0,
    waitMs: Number.isFinite(waitMs) ? Math.max(0, Math.round(waitMs)) : 0,
    errors: Array.isArray(errors) ? errors.map(String) : [String(errors)],
    needsExplanation: explanation || null,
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

export const DEFAULT_ANSWER_MIN_CHARS = 20;

/**
 * Pick the first published pack that is not already installed, preferring one
 * that ships at least one agent so the install has a visible entry point.
 * Pure: the journey feeds it the live /api/packs and /api/mypacks payloads.
 */
export function chooseInstallCandidate(packs = [], installedPackIds = []) {
  const installed = new Set((installedPackIds ?? []).map(String));
  const usable = (packs ?? []).filter((p) => p && p.id && !installed.has(String(p.id)));
  return usable.find((p) => (p.agentCount ?? 1) >= 1) ?? usable[0] ?? null;
}

/** Strip assistant-turn chrome so a bare "正在思考…" never counts as an answer. */
export function answerBodyText(text) {
  const chrome = /^(复制|重新生成|重试|停止|停止生成|正在思考…?|思考中…?|正在输入…?|生成中…?)$/;
  return String(text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !chrome.test(line))
    .join("\n")
    .trim();
}

/** True once an assistant turn carries real answer body, not just a sent/thinking state. */
export function isAnswerBody(text, { minChars = DEFAULT_ANSWER_MIN_CHARS } = {}) {
  return answerBodyText(text).length >= minChars;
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
    installTimeoutMs: 120_000,
    answerTimeoutMs: 180_000,
    spaceName: "yizuo user journey probe",
  };
}

function errorText(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

async function readJson(page, pathname) {
  const res = await page.fetch(pathname, { timeout: 30_000 });
  if (!res.ok) throw new Error(`GET ${pathname} -> HTTP ${res.status}`);
  return JSON.parse(res.body);
}

async function screenshot(page, file) {
  return page.screenshot({ path: file }).catch(() => null);
}

/** Step 2.1 (tasks 2.1): install a pack through the real market UI. */
async function runInstallPackStep({ page, config, evidenceDir }) {
  const startedAt = Date.now();
  let actions = 0;
  const errors = [];
  const evidenceFile = path.join(evidenceDir, "step-1-install-pack.png");
  try {
    await page.goto(`${config.prodUrl}/agents?tab=agents`, {
      waitUntil: "domcontentloaded",
      timeout: config.navTimeoutMs,
    });
    actions += 1;
    const installed = await readJson(page, "/api/mypacks");
    const market = await readJson(page, "/api/packs?page=1&pageSize=100");
    const installedIds = (installed.packs ?? []).map((p) => p.packId);
    const candidate = chooseInstallCandidate(market.packs ?? [], installedIds);
    if (!candidate) {
      return makeStep({
        step: "1-install-pack",
        actions,
        waitMs: Date.now() - startedAt,
        needsExplanation: "市场里没有可安装的包，用户无从开始；需人工确认是否全部已装或市场为空。",
        blocker: "no-installable-pack",
        evidencePath: await screenshot(page, evidenceFile),
      });
    }

    await page.goto(`${config.prodUrl}/agents/${encodeURIComponent(candidate.id)}`, {
      waitUntil: "domcontentloaded",
      timeout: config.navTimeoutMs,
    });
    actions += 1;
    await page.waitForSelector("[data-testid=pack-page]", { timeout: config.navTimeoutMs });

    if (!installedIds.map(String).includes(String(candidate.id))) {
      await page.click("[data-testid=pack-subscribe]", { label: "subscribe and install pack" });
      actions += 1;
      const outcome = await waitForInstallOutcome(page, config.installTimeoutMs);
      if (outcome.kind === "script-confirm") {
        await page.click("[data-testid=pack-script-confirm-ok]", { label: "confirm pack scripts" });
        actions += 1;
        const confirmed = await waitForInstallOutcome(page, config.installTimeoutMs);
        if (confirmed.kind !== "installed") {
          errors.push(confirmed.error ?? `install still not reported after script confirm (${confirmed.kind})`);
          return makeStep({
            step: "1-install-pack",
            actions,
            waitMs: Date.now() - startedAt,
            errors,
            needsExplanation: `订阅/安装 ${candidate.name} 没有返回成功报告，用户看不到失败原因。`,
            blocker: confirmed.error ? "pack-install-error" : "pack-install-timeout",
            evidencePath: await screenshot(page, evidenceFile),
          });
        }
      } else if (outcome.kind !== "installed") {
        errors.push(outcome.error ?? `install outcome: ${outcome.kind}`);
        return makeStep({
          step: "1-install-pack",
          actions,
          waitMs: Date.now() - startedAt,
          errors,
          needsExplanation: `订阅/安装 ${candidate.name} 没有返回成功报告，用户看不到失败原因。`,
          blocker: outcome.error ? "pack-install-error" : "pack-install-timeout",
          evidencePath: await screenshot(page, evidenceFile),
        });
      }
    }

    await page.goto(`${config.prodUrl}/agents?tab=mine`, {
      waitUntil: "domcontentloaded",
      timeout: config.navTimeoutMs,
    });
    actions += 1;
    const visible = await page
      .waitForFunction(
        (name) => {
          const section = document.querySelector("[data-testid=agent-market-mine-installed]");
          return Boolean(section && section.textContent.includes(name));
        },
        candidate.name,
        { timeout: config.installTimeoutMs },
      )
      .then(() => true)
      .catch(() => false);
    if (!visible) {
      errors.push(`installed entry for ${candidate.name} not visible under 我的`);
      return makeStep({
        step: "1-install-pack",
        actions,
        waitMs: Date.now() - startedAt,
        errors,
        needsExplanation: "安装后「我的」列表看不到该包，用户无法确认是否装成功。",
        blocker: "installed-entry-not-visible",
        evidencePath: await screenshot(page, evidenceFile),
      });
    }

    return makeStep({
      step: "1-install-pack",
      actions,
      waitMs: Date.now() - startedAt,
      errors,
      evidencePath: await screenshot(page, evidenceFile),
    });
  } catch (error) {
    return makeStep({
      step: "1-install-pack",
      actions,
      waitMs: Date.now() - startedAt,
      errors: [errorText(error)],
      needsExplanation: "装包步骤无法完成，需人工判断是市场、订阅还是安装环节出错。",
      blocker: "install-pack-failed",
      evidencePath: await screenshot(page, evidenceFile),
    });
  }
}

async function waitForInstallOutcome(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await page.evaluate(() => ({
      error: document.querySelector("[data-testid=pack-subscribe-error]")?.textContent?.trim() ?? null,
      scriptGate: Boolean(document.querySelector("[data-testid=pack-script-confirm]")),
      installed: Boolean(document.querySelector("[data-testid=pack-install-report]")),
    }));
    if (state.error) return { kind: "error", error: state.error };
    if (state.scriptGate) return { kind: "script-confirm" };
    if (state.installed) return { kind: "installed" };
    await page.waitForTimeout(300);
  }
  return { kind: "timeout" };
}

/** Step 2.2 (tasks 2.2): send a real question and wait for visible answer body. */
async function runFirstConversationStep({ page, config, evidenceDir, runId }) {
  const startedAt = Date.now();
  let actions = 0;
  const errors = [];
  const evidenceFile = path.join(evidenceDir, "step-2-first-conversation.png");
  const marker = `旅程探针 ${runId}`;
  try {
    await page.goto(`${config.prodUrl}/chat`, {
      waitUntil: "domcontentloaded",
      timeout: config.navTimeoutMs,
    });
    actions += 1;
    await page.waitForSelector("[data-testid=composer-input]", { timeout: config.navTimeoutMs });
    await page.fill("[data-testid=composer-input]", `请用一句话说明你能帮我做什么（${marker}）`);
    actions += 1;
    await page.waitForFunction(
      () => {
        const button = document.querySelector("[data-testid=composer-send]");
        return Boolean(button && !button.disabled);
      },
      undefined,
      { timeout: 15_000 },
    );
    await page.click("[data-testid=composer-send]", { label: "send journey question" });
    actions += 1;

    const sentAt = Date.now();
    const result = await waitForAnswerBody(page, marker, config.answerTimeoutMs);
    const waitMs = Date.now() - sentAt;
    if (result.error) errors.push(result.error);
    if (!result.body) {
      return makeStep({
        step: "2-first-conversation",
        actions,
        waitMs,
        errors,
        needsExplanation: result.hasUser
          ? "消息已发出但没有出现回答正文，用户只能看到「已发送」；需人工排查会话后端。"
          : "点击发送后页面上找不到这条消息，用户不知道是否发出。",
        blocker: result.error ? "answer-error" : result.hasUser ? "no-answer-body" : "message-not-sent",
        evidencePath: await screenshot(page, evidenceFile),
      });
    }

    writeFileSync(path.join(evidenceDir, "step-2-first-conversation-answer.txt"), `${result.body}\n`);
    return makeStep({
      step: "2-first-conversation",
      actions,
      waitMs,
      errors,
      evidencePath: (await screenshot(page, evidenceFile)) ?? evidenceFile,
    });
  } catch (error) {
    return makeStep({
      step: "2-first-conversation",
      actions,
      waitMs: Date.now() - startedAt,
      errors: [errorText(error)],
      needsExplanation: "首轮对话无法完成，需人工判断是输入、发送还是会话后端出错。",
      blocker: "first-conversation-failed",
      evidencePath: await screenshot(page, evidenceFile),
    });
  }
}

async function waitForAnswerBody(page, marker, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastText = null;
  let lastState = { hasUser: false };
  while (Date.now() < deadline) {
    const state = await page.evaluate((wanted) => {
      const selector =
        '[data-testid="turn-user"],[data-testid="turn-assistant"],[data-testid="turn-error-block"]';
      const turns = [...document.querySelectorAll(selector)];
      const user = turns.find(
        (el) => el.getAttribute("data-testid") === "turn-user" && el.textContent.includes(wanted),
      );
      if (!user) return { hasUser: false };
      const after = turns.slice(turns.indexOf(user) + 1);
      const assistant = after.find((el) => el.getAttribute("data-testid") === "turn-assistant") ?? null;
      const failure = after.find((el) => el.getAttribute("data-testid") === "turn-error-block") ?? null;
      return {
        hasUser: true,
        streaming: assistant?.getAttribute("data-streaming") ?? null,
        text: assistant?.innerText ?? null,
        error: failure?.innerText?.trim() ?? null,
      };
    }, marker);
    lastState = state;
    if (state.error) return { ...state, body: null };
    if (state.hasUser && isAnswerBody(state.text)) {
      // Candidate body: accept when streaming ended, or when the text stopped
      // changing for one poll (the answer is visibly there even if a stale
      // "thinking" marker lingers — see baseline observation 5).
      if (state.streaming !== "true" || state.text === lastText) {
        return { ...state, body: answerBodyText(state.text) };
      }
      lastText = state.text;
    }
    await page.waitForTimeout(300);
  }
  return { ...lastState, body: null, error: null };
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
    task = await globalThis.taskSpace(config.spaceName);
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

    // Steps 2.1/2.2 hang off the same array and stop at the first blocker.
    if (gate.ok) {
      const install = await runInstallPackStep({ page, config, evidenceDir });
      steps.push(install);
      if (!install.blocker) {
        const runId = Date.now().toString(36);
        steps.push(await runFirstConversationStep({ page, config, evidenceDir, runId }));
      }
    }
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
