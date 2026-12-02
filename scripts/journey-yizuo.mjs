// scripts/journey-yizuo.mjs — 壹座非技术用户旅程探针 (openspec: yizuo-user-journey).
//
// Skeleton (tasks 1.1–1.3) plus the four journey steps (2.1 install pack,
// 2.2 first conversation, 2.3 save as plan, 2.4 reuse/share). Opens the live
// prod entry, asserts the current logged-in identity comes from the real
// ego-browser session, and writes a JSON+Markdown report — no new framework.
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
 * A zero-MCP pack wins: a cell already sitting at its MCP ceiling (30 servers)
 * refuses any install that would add a server, so only mcpCount===0 is reliably
 * installable there. Pure: the journey feeds it the live API payloads.
 */
export function chooseInstallCandidate(packs = [], installedPackIds = []) {
  const installed = new Set((installedPackIds ?? []).map(String));
  const usable = (packs ?? []).filter((p) => p && p.id && !installed.has(String(p.id)));
  return (
    usable.find((p) => p.mcpCount === 0 && (p.agentCount ?? 1) >= 1) ??
    usable.find((p) => (p.agentCount ?? 1) >= 1) ??
    usable[0] ??
    null
  );
}

/** First agent a pack manifest declares — the role the conversation can run as. */
export function packRoleOf(manifest) {
  const agent = (manifest?.agents ?? []).find((a) => a && typeof a.id === "string" && a.id.trim());
  return agent ? { id: agent.id.trim(), name: agent.name || agent.id } : null;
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
    roleSelectTimeoutMs: 120_000,
    // A zero-MCP pack (no skills, one agent) is deliberate: the account's cell
    // already carries 30 MCP servers (the hard ceiling), so any pack that adds
    // a server is refused. Override to use a different fixture pack.
    testPackId: process.env.JOURNEY_TEST_PACK_ID || "G5fv20BuxoXfvo91jPqNRg",
    cleanupTimeoutMs: 120_000,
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

/** Just the MCP budget slice of /api/ready (observability, never a ready gate). */
function readyBudget(ready) {
  return ready?.injectionSurface?.budget ?? null;
}

/**
 * The pack step 2 installs. A fixed zero-MCP fixture pack when configured (so
 * every run is identical and stays under the cell's MCP ceiling), else the first
 * installable zero-MCP market pack. Returns `{candidate, role}`.
 */
async function resolveInstallCandidate(page, config, installedIds) {
  if (config.testPackId) {
    try {
      const detail = await readJson(page, `/api/packs/${encodeURIComponent(config.testPackId)}`);
      return {
        candidate: {
          id: detail.id,
          name: detail.name,
          agentCount: (detail.manifest?.agents ?? []).length,
          mcpCount: (detail.manifest?.mcpServers ?? []).length,
        },
        role: packRoleOf(detail.manifest),
      };
    } catch (error) {
      // fall through to the market picker rather than dead-ending the journey
      console.warn(`journey-yizuo: fixture pack unavailable (${errorText(error)}), using market picker`);
    }
  }
  const market = await readJson(page, "/api/packs?page=1&pageSize=100");
  const candidate = chooseInstallCandidate(market.packs ?? [], installedIds);
  if (!candidate) return { candidate: null, role: null };
  const detail = await readJson(page, `/api/packs/${encodeURIComponent(candidate.id)}`).catch(() => null);
  return { candidate, role: packRoleOf(detail?.manifest) };
}

async function screenshot(page, file) {
  return page.screenshot({ path: file }).catch(() => null);
}

/** Step 2.1 (tasks 2.1): install a pack through the real market UI. */
async function runInstallPackStep({ page, config, evidenceDir, state }) {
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
    const installedIds = (installed.packs ?? []).map((p) => p.packId);
    const resolved = await resolveInstallCandidate(page, config, installedIds);
    const candidate = resolved.candidate;
    state.role = resolved.role;
    state.candidateId = candidate?.id ?? null;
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
    const budgetBefore = await readJson(page, "/api/ready").catch(() => null);
    const alreadyInstalled = installedIds.map(String).includes(String(candidate.id));

    await page.goto(`${config.prodUrl}/agents/${encodeURIComponent(candidate.id)}`, {
      waitUntil: "domcontentloaded",
      timeout: config.navTimeoutMs,
    });
    actions += 1;
    await page.waitForSelector("[data-testid=pack-page]", { timeout: config.navTimeoutMs });

    if (!alreadyInstalled) {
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
      // This run installed it; the run's cleanup uninstalls it again so the
      // account returns to its pre-run state.
      state.installedByProbe = true;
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

    // Record the cell MCP budget around the install so the 30-server ceiling
    // is visible in the evidence rather than inferred from a later failure.
    // Retry briefly: the install restarts the runtime, so /api/ready can be
    // transiently unavailable right when the install reports success.
    let budgetAfter = null;
    for (let i = 0; i < 10 && !budgetAfter; i += 1) {
      budgetAfter = await readJson(page, "/api/ready").catch(() => null);
      if (!budgetAfter) await page.waitForTimeout(1000);
    }
    writeFileSync(
      path.join(evidenceDir, "step-1-mcp-budget.json"),
      `${JSON.stringify(
        {
          testPackId: candidate.id,
          alreadyInstalled,
          installedByProbe: state.installedByProbe === true,
          role: state.role,
          before: readyBudget(budgetBefore),
          after: readyBudget(budgetAfter),
        },
        null,
        2,
      )}\n`,
    );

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

/** Wait until /api/ready reports the runtime initialised (bounded). */
async function waitForServerReady(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ready = await readJson(page, "/api/ready");
      if (ready?.ready === true) return true;
    } catch {
      /* transient while the child restarts */
    }
    await page.waitForTimeout(1000);
  }
  return false;
}

/** Click the sidebar's「新建」control (expanded button, else the collapsed rail). */
async function startBlankConversation(page) {
  for (const selector of ["[data-testid=new-chat-btn]", "[data-testid=nav-rail-new]"]) {
    const present = await page
      .evaluate((sel) => Boolean(document.querySelector(sel)), selector)
      .catch(() => false);
    if (!present) continue;
    await page.click(selector, { label: "start a new conversation" });
    return { ok: true, actions: 1 };
  }
  return { ok: false, actions: 0, blocker: "no-new-conversation-control", error: "页面上找不到「新建」入口" };
}

/**
 * Assert the view is a genuinely blank conversation: no rendered turns for
 * three consecutive polls, with the composer present. Guards against a
 * new_session that was refused and left the previous transcript on screen.
 */
async function waitForBlankConversation(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let streak = 0;
  let last = null;
  let error = null;
  while (Date.now() < deadline) {
    last = await page
      .evaluate(() => ({
        turns: document.querySelectorAll('[data-testid="turn-user"],[data-testid="turn-assistant"]').length,
        composer: Boolean(document.querySelector("[data-testid=composer-input]")),
      }))
      .catch((e) => {
        error = errorText(e);
        return null;
      });
    if (last && last.composer && last.turns === 0) {
      streak += 1;
      if (streak >= 3) return { ok: true };
    } else {
      streak = 0;
    }
    await page.waitForTimeout(300);
  }
  return {
    ok: false,
    error: error ?? (last ? `still ${last.turns} turn(s) on the view after 新建` : null),
  };
}

/**
 * Candidate #1: pick a pack role through「与谁对话」and assert the trigger label
 * switched to it. Returns `{ok, actions, blocker?, error?, label?}`.
 */
async function selectPackRole(page, role, timeoutMs) {
  let actions = 0;
  try {
    await page.waitForSelector("[data-testid=agent-preset-picker]", { timeout: timeoutMs });
  } catch {
    return { ok: false, actions, blocker: "role-picker-missing", error: "页面上找不到「与谁对话」选择器" };
  }
  await page.click("[data-testid=agent-preset-picker]", { label: "open who-to-talk-to picker" });
  actions += 1;
  const selector = `[data-testid=agent-preset-option][data-preset-id="${String(role.id).replace(/["\\]/g, "\\$&")}"]`;
  const deadline = Date.now() + timeoutMs;
  let present = false;
  while (Date.now() < deadline) {
    present = await page
      .evaluate((sel) => Boolean(document.querySelector(sel)), selector)
      .catch(() => false);
    if (present) break;
    await page.waitForTimeout(500);
  }
  if (!present) {
    return {
      ok: false,
      actions,
      blocker: "pack-role-not-listed",
      error: `角色「${role.name}」(${role.id}) 没有出现在「与谁对话」列表里`,
    };
  }
  await page.click(selector, { label: `select role ${role.name}` });
  actions += 1;
  const applied = await page
    .waitForFunction(
      (name) => {
        const trigger = document.querySelector("[data-testid=agent-preset-picker]");
        return Boolean(
          trigger &&
            trigger.getAttribute("data-pending") !== "true" &&
            (trigger.textContent ?? "").includes(name),
        );
      },
      role.name,
      { timeout: timeoutMs },
    )
    .then(() => true)
    .catch(() => false);
  if (!applied) {
    return {
      ok: false,
      actions,
      blocker: "role-selection-ineffective",
      error: `选择角色「${role.name}」后聊天头仍显示旧角色（服务端很可能拒绝了切换）`,
    };
  }
  return { ok: true, actions, label: role.name };
}

/**
 * Step 2.2 (tasks 2.2): start a NEW blank conversation, pick the installed
 * pack's role through「与谁对话」, send a real question and wait for answer body.
 * A fresh conversation per run is what makes reruns independent: /chat restores
 * the last session, which may be a different (even stuck) conversation.
 */
async function runFirstConversationStep({ page, config, evidenceDir, runId, state }) {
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

    // Install restarts the runtime; a new_session sent while it initialises is
    // refused and would leave the old transcript on screen.
    await waitForServerReady(page, config.navTimeoutMs);
    const opened = await startBlankConversation(page);
    actions += opened.actions;
    if (!opened.ok) {
      return makeStep({
        step: "2-first-conversation",
        actions,
        waitMs: Date.now() - startedAt,
        errors: opened.error ? [opened.error] : [],
        needsExplanation: "页面上找不到「新建」入口，用户只能继续旧会话；需人工确认入口是否被隐藏。",
        blocker: opened.blocker,
        evidencePath: await screenshot(page, evidenceFile),
      });
    }
    const blank = await waitForBlankConversation(page, config.navTimeoutMs);
    if (!blank.ok) {
      return makeStep({
        step: "2-first-conversation",
        actions,
        waitMs: Date.now() - startedAt,
        errors: blank.error ? [blank.error] : [],
        needsExplanation: "点了「新建」之后页面仍有旧回合，探针消息会落进旧会话；需人工确认新建会话是否真的清空。",
        blocker: "session-not-blank",
        evidencePath: await screenshot(page, evidenceFile),
      });
    }

    // Candidate #1 (「与谁对话 → 点 pack 角色」): dsh refuses a preset switch on
    // a session that already has turns, so the blank conversation is exactly
    // where this path can succeed. Assert it visibly took effect — a silent
    // failure would look to the user like the new role answered.
    let roleLabel = null;
    if (state?.role?.id) {
      const role = await selectPackRole(page, state.role, config.roleSelectTimeoutMs);
      actions += role.actions;
      if (!role.ok) {
        errors.push(role.error ?? role.blocker);
        return makeStep({
          step: "2-first-conversation",
          actions,
          waitMs: Date.now() - startedAt,
          errors,
          needsExplanation: "在空白会话里点了「与谁对话」的 pack 角色，聊天头没有切换；用户不会察觉，会以为新角色已回答。",
          blocker: role.blocker,
          evidencePath: await screenshot(page, evidenceFile),
        });
      }
      roleLabel = role.label;
    }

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
    writeFileSync(
      path.join(evidenceDir, "step-2-selected-role.json"),
      `${JSON.stringify({ requested: state?.role ?? null, appliedLabel: roleLabel }, null, 2)}\n`,
    );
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

/** Quiet JSON fetch: HTTP errors are returned, not thrown (poll loops need that). */
async function pageJson(page, pathname, options) {
  return page.evaluate(
    async ({ pathname, options }) => {
      const res = await fetch(pathname, { credentials: "include", ...(options ?? {}) });
      return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
    },
    { pathname, options },
  );
}

/** Wait until the session has no running/queued turn (preset writes 409 while streaming). */
async function waitForSessionIdle(page, sessionId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const listed = await pageJson(page, "/api/chat-history/sessions");
    const row = (listed.body?.sessions ?? []).find((s) => s.id === sessionId);
    if (row && !row.turnStatus) return true;
    await page.waitForTimeout(1_000);
  }
  return false;
}

/** Step 2.3 (tasks 2.3): save the conversation as a plan, then see it under 「我的」. */
async function runSaveAsPlanStep({ page, config, evidenceDir, ctx }) {
  const startedAt = Date.now();
  let actions = 0;
  const errors = [];
  let blocker = null;
  let presetId = null;
  const planName = `旅程方案-${ctx.runId}`;
  const persona = "你是旅程探针保存的方案助手，用中文简短回答，不编造。";
  try {
    // Reuse the conversation step 2.2 just created (found by its run marker);
    // a later refactor can hand the id over via ctx.sessionId. If the cell
    // rolled and that session no longer loads, bootstrap a one-turn session —
    // this does not assert an answer (that is step 2's job).
    let sourceId = ctx.sessionId ?? null;
    if (!sourceId) {
      const listed = await pageJson(page, "/api/chat-history/sessions");
      sourceId =
        (listed.body?.sessions ?? []).find(
          (s) => ctx.runId && String(s.title ?? "").includes(`旅程探针 ${ctx.runId}`),
        )?.id ?? null;
    }
    if (!sourceId) {
      actions += 3;
      await page.goto(`${config.prodUrl}/chat`, { waitUntil: "domcontentloaded", timeout: config.navTimeoutMs });
      await page.waitForSelector("[data-testid=composer-input]", { state: "visible", timeout: config.navTimeoutMs });
      await page.fill("[data-testid=composer-input]", "旅程探针：请用一句话回答 1+1 等于几。");
      await page.click("[data-testid=composer-send]", { label: "send save-step bootstrap question" });
      await page.waitForSelector("[data-testid=chat-header]", { state: "visible", timeout: config.navTimeoutMs });
      const listed = await pageJson(page, "/api/chat-history/sessions");
      sourceId = listed.body?.current ?? null;
    } else {
      actions++;
      await page.goto(`${config.prodUrl}/chat/${sourceId}`, { waitUntil: "domcontentloaded", timeout: config.navTimeoutMs });
      await page.waitForSelector("[data-testid=chat-header]", { state: "visible", timeout: config.navTimeoutMs });
    }
    if (!sourceId) {
      return makeStep({
        step: "3-save-as-plan",
        actions,
        waitMs: Date.now() - startedAt,
        errors,
        needsExplanation: "无法建立一个可用于保存的会话；用户需先完成一次对话（步骤二）再回来。",
        blocker: "no-conversation-to-save",
      });
    }
    ctx.sourceSessionId = sourceId;

    // The preset write path 409s while a turn streams; saving mid-answer would
    // look like a save button that does nothing. Wait for the turn to settle.
    const idle = await waitForSessionIdle(page, sourceId, config.answerTimeoutMs);
    if (!idle) {
      return makeStep({
        step: "3-save-as-plan",
        actions,
        waitMs: Date.now() - startedAt,
        errors,
        needsExplanation: "会话一直在生成回答，保存动作会被运行时拒绝；用户此时点保存只会看到失败。",
        blocker: "conversation-not-idle",
        evidencePath: await screenshot(page, path.join(evidenceDir, "step-3-mine.png")),
      });
    }
    actions++;
    await page.click("[data-testid=chat-header-overflow]", { label: "open session menu" });
    await page.waitForSelector("[data-testid=session-menu]", { state: "visible", timeout: 8_000 });
    actions++;
    await page.click("[data-testid=session-save-solution]", { label: "save session as plan" });
    await page.waitForSelector("[data-testid=session-solution-save]", { state: "visible", timeout: 20_000 });

    actions += 2;
    await page.fill("[data-testid=session-solution-name]", planName);
    await page.fill("[data-testid=session-solution-persona]", persona);
    actions++;
    await page.click("[data-testid=session-solution-save]", { label: "confirm save plan" });
    await page.waitForSelector("[data-testid=session-solution-saved]", { state: "visible", timeout: 30_000 });
    await screenshot(page, path.join(evidenceDir, "step-3-saved.png"));

    const presets = await pageJson(page, "/api/agent/presets");
    const row = (presets.body?.presets ?? []).find((p) => p.name === planName);
    if (!row) {
      errors.push("保存提示已出现，但 /api/agent/presets 里找不到该方案");
      blocker = "plan-not-saved";
    } else {
      presetId = row.id;
      ctx.planId = row.id;
      ctx.planName = planName;

      // 「我的」 = the 我的专家 section of the assistant picker (always
      // present, cell-scoped). The /agents list is best-effort: some
      // deployments run with the market flag off and never mount it.
      actions += 2;
      await page.keyboard.press("Escape");
      await page.click("[data-testid=agent-preset-picker]", { label: "open assistant picker" });
      await page.waitForSelector("[data-testid=agent-preset-picker-menu]", { state: "visible", timeout: 8_000 });
      const visible = await page
        .waitForSelector(`[data-testid=agent-preset-picker-menu] [data-preset-id="${row.id}"]`, {
          state: "visible",
          timeout: 15_000,
        })
        .then(() => true)
        .catch(() => false);
      // The 我的专家 section sits at the menu's bottom; scroll it into view so
      // the evidence screenshot actually shows the saved name.
      await page
        .evaluate((id) => {
          document.querySelector(`[data-preset-id="${id}"]`)?.scrollIntoView({ block: "center" });
        }, row.id)
        .catch(() => null);
      await page.waitForTimeout(300);
      await screenshot(page, path.join(evidenceDir, "step-3-mine.png"));
      if (!visible) {
        errors.push(`「我的专家」列表没有出现 ${row.id}`);
        blocker = "plan-not-in-mine";
      }
      await page.goto(`${config.prodUrl}/agents`, { waitUntil: "domcontentloaded", timeout: config.navTimeoutMs }).catch(() => null);
      await page
        .waitForSelector(`[data-testid="preset-item-${row.id}"]`, { state: "visible", timeout: 15_000 })
        .then(() => screenshot(page, path.join(evidenceDir, "step-3-agents.png")))
        .catch(() => null);
    }
    writeFileSync(
      path.join(evidenceDir, "step-3-save-as-plan.json"),
      `${JSON.stringify({ sourceSessionId: sourceId, planName, presetId, blocker }, null, 2)}\n`,
    );
  } catch (error) {
    errors.push(errorText(error));
    blocker ??= "step-3-failed";
  }
  return makeStep({
    step: "3-save-as-plan",
    actions,
    waitMs: Date.now() - startedAt,
    errors,
    needsExplanation: blocker ? "保存方案依赖会话菜单和会话内容；任一处不可用，用户都无法自己把会话沉淀成方案。" : null,
    blocker,
    evidencePath: path.join(evidenceDir, "step-3-mine.png"),
  });
}

/** Step 2.4 (tasks 2.4): reuse the saved plan in a new conversation and/or share it. */
async function runReuseShareStep({ page, config, evidenceDir, ctx }) {
  const startedAt = Date.now();
  let actions = 0;
  const errors = [];
  let blocker = null;
  let reuse = false;
  let share = false;
  let agentPreset = null;
  try {
    if (!ctx.planId) {
      return makeStep({
        step: "4-reuse-share",
        actions,
        waitMs: Date.now() - startedAt,
        errors,
        needsExplanation: "上一步没有产出可复用的方案，用户无法从它继续。",
        blocker: "no-plan-to-reuse",
      });
    }

    // Reuse: a NEW conversation must start under the saved plan.
    const made = await pageJson(page, "/api/chat-history/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const newSessionId = made.body?.id;
    actions++;
    await page.goto(`${config.prodUrl}/chat`, { waitUntil: "domcontentloaded", timeout: config.navTimeoutMs });
    await page.waitForSelector("[data-testid=agent-preset-picker]", { state: "visible", timeout: config.navTimeoutMs });

    // Reuse is confirmed by the picker label: it only changes after the server
    // accepts the switch and broadcasts agent_changed. The session's persisted
    // agentPreset lags until the next turn, so it is recorded, not asserted.
    // A freshly saved preset can miss the runtime roster; a plain refresh is
    // what a stuck user would do, so retry once.
    const planLabel = ctx.planName ?? ctx.planId;
    for (let attempt = 0; attempt < 2 && !reuse; attempt++) {
      if (attempt > 0) {
        await page.reload({ waitUntil: "domcontentloaded", timeout: config.navTimeoutMs });
        await page.waitForSelector("[data-testid=agent-preset-picker]", { state: "visible", timeout: config.navTimeoutMs });
      }
      actions++;
      await page.click("[data-testid=agent-preset-picker]", { label: "open assistant picker" });
      await page.waitForSelector("[data-testid=agent-preset-picker-menu]", { state: "visible", timeout: 8_000 });
      await page.waitForSelector(`[data-preset-id="${ctx.planId}"]`, { state: "visible", timeout: 10_000 });
      await page.click(`[data-preset-id="${ctx.planId}"]`, { label: "choose saved plan" });
      for (let i = 0; i < 30 && !reuse; i++) {
        const label = await page.evaluate(() => document.querySelector("[data-testid=agent-preset-picker]")?.innerText ?? "");
        reuse = label.includes(planLabel);
        if (!reuse) await page.waitForTimeout(500);
      }
    }
    const listed = await pageJson(page, "/api/chat-history/sessions");
    agentPreset = (listed.body?.sessions ?? []).find((s) => s.id === newSessionId)?.agentPreset ?? null;
    await screenshot(page, path.join(evidenceDir, "step-4-reuse.png"));
    if (!reuse) errors.push(`新会话的选择器未切到「${planLabel}」（当前 agentPreset=${agentPreset ?? "?"}）`);

    // Share: the source conversation must yield a shareable token.
    if (ctx.sourceSessionId) {
      actions += 4;
      await page.goto(`${config.prodUrl}/chat/${ctx.sourceSessionId}`, {
        waitUntil: "domcontentloaded",
        timeout: config.navTimeoutMs,
      });
      await page.waitForSelector("[data-testid=chat-header]", { state: "visible", timeout: config.navTimeoutMs });
      await page.click("[data-testid=chat-header-overflow]", { label: "open session menu" });
      await page.waitForSelector("[data-testid=session-menu]", { state: "visible", timeout: 8_000 });
      await page.click("[data-testid=session-menu-share]", { label: "share conversation" });
      await page.waitForSelector("[data-testid=session-menu-share-note]", { state: "visible", timeout: 8_000 });
      const shares = await pageJson(page, "/api/share");
      share = (shares.body?.shares ?? []).some((s) => s.sessionId === ctx.sourceSessionId);
      if (!share) errors.push("分享菜单有反馈，但 /api/share 里没有该会话的有效分享");
      await screenshot(page, path.join(evidenceDir, "step-4-share.png"));
    }

    if (!reuse && !share) blocker = "reuse-and-share-failed";
    writeFileSync(
      path.join(evidenceDir, "step-4-reuse-share.json"),
      `${JSON.stringify({ planId: ctx.planId, newSessionId, agentPreset, reuse, share }, null, 2)}\n`,
    );
  } catch (error) {
    errors.push(errorText(error));
    blocker = "step-4-failed";
  }
  return makeStep({
    step: "4-reuse-share",
    actions,
    waitMs: Date.now() - startedAt,
    errors,
    needsExplanation: blocker ? "复用（新会话以方案开局）与分享链接都失败，用户无法从方案继续或分享。" : null,
    blocker,
    evidencePath: path.join(evidenceDir, "step-4-reuse.png"),
  });
}

// ── ego-browser branch ───────────────────────────────────────────────────────
/**
 * Uninstall the fixture pack this run installed, so reruns and the account see
 * the pre-run state. No-op when the pack was already installed before the run.
 */
async function cleanupProbePack(page, config, state, evidenceDir) {
  if (!page || !state.installedByProbe || !state.candidateId) return;
  const res = await page.fetch(`/api/mypacks/${encodeURIComponent(state.candidateId)}?force=1`, {
    method: "DELETE",
    timeout: config.cleanupTimeoutMs,
  });
  writeFileSync(
    path.join(evidenceDir, "step-1-account-cleanup.json"),
    `${JSON.stringify(
      {
        packId: state.candidateId,
        method: "DELETE",
        status: res.status,
        ok: res.ok,
        restored: "probe-installed fixture pack uninstalled",
      },
      null,
      2,
    )}\n`,
  );
}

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
  let page = null;
  const installState = {};
  let exitCode = 0;

  try {
    task = await globalThis.taskSpace(config.spaceName);
    page = task.page("p1");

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

    // Steps 2.1–2.4 hang off the same array and stop at the first blocker.
    if (gate.ok) {
      const install = await runInstallPackStep({ page, config, evidenceDir, state: installState });
      steps.push(install);
      if (!install.blocker) {
        const runId = Date.now().toString(36);
        const conversation = await runFirstConversationStep({
          page,
          config,
          evidenceDir,
          runId,
          state: installState,
        });
        steps.push(conversation);
        // 2.3/2.4 reuse the conversation 2.2 just created (found by its run
        // marker) and the plan 2.3 saved.
        if (!conversation.blocker) {
          const ctx = { runId };
          const save = await runSaveAsPlanStep({ page, config, evidenceDir, ctx });
          steps.push(save);
          if (!save.blocker) {
            steps.push(await runReuseShareStep({ page, config, evidenceDir, ctx }));
          }
        }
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
    // Restore account state when this run installed the fixture pack itself.
    // A pack that was already there before the run is left untouched.
    await cleanupProbePack(page, config, installState, evidenceDir).catch((error) => {
      try {
        writeFileSync(
          path.join(evidenceDir, "step-1-account-cleanup.json"),
          `${JSON.stringify({ packId: installState.candidateId, ok: false, error: errorText(error) }, null, 2)}\n`,
        );
      } catch {
        /* evidence must never mask the run result */
      }
    });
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
