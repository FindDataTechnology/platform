// Playwright provider — the bundled browser runtime (@playwright/mcp's
// playwright-core + Chromium) as a broker provider.
//
// Third provider beside steel (cluster self-hosted) and cdp-cloud (a raw CDP
// endpoint). It drives the broker's fixed step vocabulary in-process with
// playwright-core's Chromium — the same runtime the image bakes at
// /opt/browser-mcp for the browser lane — so browser-control's judge/lease
// calls can be served without a Steel deployment.
//
// Honest absence (ability-cloud-split): the browser runtime is NOT part of the
// thin platform image any more (docker/tool-browser.Dockerfile carries it).
// When this deployment cannot resolve playwright-core or a chromium binary,
// acquire/run fail with the reason instead of pretending a browser exists;
// an unsupported form (no CDP handle, no live view) is reported absent, never
// faked.

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolveChromium } from "../../../lib/browser-runtime.js";

const DEFAULT_TIMEOUT_MS = 30_000;

export function createPlaywrightProvider({
  playwright: injected = null,
  env = process.env,
  chromiumPath = null,
  headless = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const sessions = new Map();
  let seq = 0;

  function loadPlaywrightCore() {
    if (injected) return injected;
    // 1) The bundled runtime: @playwright/mcp ships playwright-core beside its
    //    cli.js, and BROWSER_MCP_CLI points at it in the image/desktop.
    const cli = (env.BROWSER_MCP_CLI || "").trim();
    if (cli && existsSync(cli)) {
      try {
        return createRequire(cli)("playwright-core");
      } catch {
        /* fall through to the plain repo resolution */
      }
    }
    // 2) The repo/desktop tree: playwright-core resolvable from this module.
    try {
      return createRequire(import.meta.url)("playwright-core");
    } catch {
      return null;
    }
  }

  function resolveExecutable() {
    if (chromiumPath) return existsSync(chromiumPath) ? chromiumPath : null;
    return resolveChromium(env);
  }

  function runtimeAbsence(mod, executable) {
    if (!mod) {
      return "playwright runtime not installed in this deployment (no playwright-core; the browser runtime lives in the tool-browser image)";
    }
    if (!executable) {
      return "no chromium binary found for the playwright provider (set BROWSER_CHROMIUM_PATH or PLAYWRIGHT_BROWSERS_PATH)";
    }
    return null;
  }

  // B form (lease): no CDP handle is exposed — the broker checks
  // capabilities.cdp before calling, so acquire here is only reachable from the
  // A form. `context` (owner login state) is ignored: contextReuse is false.
  async function acquire(_opts = {}) {
    const mod = loadPlaywrightCore();
    const executable = resolveExecutable();
    const absent = runtimeAbsence(mod, executable);
    if (absent) return { ok: false, status: "unknown", reason: absent };
    let browser;
    try {
      const wantHeadless = headless === null ? env.BROWSER_HEADLESS !== "0" : headless;
      browser = await mod.chromium.launch({
        executablePath: executable,
        headless: wantHeadless,
        // Container posture (lib/browser-runtime.js has the same reasoning): the
        // runtime runs as non-root `node`, where Chromium's sandbox cannot start
        // and /dev/shm is small.
        ...(env.BROWSER_SANDBOX === "1" ? {} : { args: ["--no-sandbox", "--disable-dev-shm-usage"] }),
      });
      const context = await browser.newContext();
      const page = await context.newPage();
      const sessionId = `playwright-${++seq}`;
      sessions.set(sessionId, { browser, page });
      return { ok: true, sessionId, cdpEndpoint: null, liveViewUrl: null };
    } catch (e) {
      try {
        await browser?.close();
      } catch {
        /* best-effort */
      }
      return { ok: false, status: "unknown", reason: `playwright launch failed: ${oneLine(e)}` };
    }
  }

  // A form (judge): the broker's step vocabulary against the session page.
  // Verdicts keep the broker's honesty rules: a step that cannot be executed is
  // a fail, a step that never matched its assertion after the budget is a fail,
  // nothing recognizable ran is unknown, and unknown is never rewritten to pass.
  async function run({ sessionId, steps = [] } = {}) {
    const session = sessions.get(sessionId);
    if (!session) return { status: "unknown", reason: "playwright session not found" };
    if (!Array.isArray(steps) || steps.length === 0) return { status: "unknown", reason: "no recognizable steps" };
    const { page } = session;
    const artifacts = [];
    let lastPage = { url: page.url() };
    let executed = 0;

    const readText = async () => {
      try {
        const text = await page.evaluate(() => (document.body ? document.body.innerText : ""));
        lastPage = { url: page.url() };
        return String(text ?? "");
      } catch {
        return "";
      }
    };

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (!step || typeof step !== "object") continue;
      try {
        if (step.op === "assertText") {
          const needle = String(step.text ?? "");
          if (!needle) return { status: "unknown", reason: `assertText step ${i} has no text` };
          const deadline = Date.now() + Number(step.timeout ?? 10_000);
          let text = "";
          for (;;) {
            text = await readText();
            if (text.includes(needle)) break;
            if (Date.now() >= deadline) {
              executed += 1;
              return { status: "fail", failedStep: i, reason: `assertText: ${JSON.stringify(needle)} not found in page text`, evidence: { page: lastPage, artifacts } };
            }
            await new Promise((r) => setTimeout(r, 250));
          }
          executed += 1;
          continue;
        }
        if (step.op === "assertVisible") {
          const target = String(step.target ?? "");
          if (!target) return { status: "unknown", reason: `assertVisible step ${i} has no target` };
          const text = await readText();
          const inText = text.includes(target);
          let visible = false;
          if (!inText) {
            try {
              visible = await page.locator(target).first().isVisible();
            } catch {
              visible = false;
            }
          }
          executed += 1;
          if (!inText && !visible) {
            return { status: "fail", failedStep: i, reason: `assertVisible: target ${JSON.stringify(target)} not visible`, evidence: { page: lastPage, artifacts } };
          }
          continue;
        }
        if (step.op === "goto") {
          if (!step.url) return { status: "unknown", reason: `goto step ${i} has no url` };
          await page.goto(String(step.url), { timeout: Number(step.timeout ?? timeoutMs), waitUntil: "domcontentloaded" });
          lastPage = { url: page.url() };
          executed += 1;
          continue;
        }
        if (step.op === "waitFor") {
          if (step.ms) {
            await page.waitForTimeout(Number(step.ms));
          } else if (step.text) {
            await page.getByText(String(step.text)).first().waitFor({ state: step.state || "visible", timeout: Number(step.timeout ?? timeoutMs) });
          } else if (step.target) {
            await page.locator(String(step.target)).first().waitFor({ state: step.state || "visible", timeout: Number(step.timeout ?? timeoutMs) });
          } else {
            continue;
          }
          lastPage = { url: page.url() };
          executed += 1;
          continue;
        }
        if (step.op === "click") {
          const target = String(step.target ?? "");
          if (!target) return { status: "unknown", reason: `click step ${i} has no target` };
          const timeout = Number(step.timeout ?? timeoutMs);
          try {
            await page.locator(target).first().click({ timeout });
          } catch (e) {
            // `target` may be visible text rather than a selector (the Steel
            // vocabulary accepts both); retry by text once before failing.
            if (/Selector|locator|not an? (?:element|valid selector)/i.test(oneLine(e))) {
              await page.getByText(target).first().click({ timeout });
            } else {
              throw e;
            }
          }
          lastPage = { url: page.url() };
          executed += 1;
          continue;
        }
        if (step.op === "fill") {
          const target = String(step.target ?? "");
          if (!target) return { status: "unknown", reason: `fill step ${i} has no target` };
          await page.locator(target).first().fill(String(step.value ?? ""), { timeout: Number(step.timeout ?? timeoutMs) });
          lastPage = { url: page.url() };
          executed += 1;
          continue;
        }
        if (step.op === "screenshot") {
          const buf = await page.screenshot({ fullPage: step.fullPage === true, type: "png" });
          artifacts.push({ kind: "screenshot", format: "png", data: buf.toString("base64"), step: i });
          lastPage = { url: page.url() };
          executed += 1;
          continue;
        }
        // Unknown op: skipped, counted as nothing executed (same as steel).
      } catch (e) {
        const reason = oneLine(e);
        // A dead page/browser is an environment fault (unknown), not a verdict
        // about the page.
        if (/Target (page|closed)|browser has been closed|has been closed/i.test(reason)) {
          return { status: "unknown", reason: `playwright session lost: ${reason}`, evidence: { page: lastPage, artifacts } };
        }
        return { status: "fail", failedStep: i, reason, evidence: { page: lastPage, artifacts } };
      }
    }
    if (executed === 0) return { status: "unknown", reason: "no recognizable steps" };
    return { status: "pass", evidence: { page: lastPage, ran: steps.length, artifacts } };
  }

  async function release(sessionId) {
    const session = sessions.get(sessionId);
    if (!session) return { ok: false, reason: "no such playwright session" };
    sessions.delete(sessionId);
    try {
      await session.browser.close();
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: oneLine(e) };
    }
  }

  async function liveView() {
    return { ok: false, reason: "playwright provider has no interactive live view" };
  }

  async function health() {
    const absent = runtimeAbsence(loadPlaywrightCore(), resolveExecutable());
    return absent ? { ok: false, reason: absent } : { ok: true };
  }

  return {
    name: "playwright",
    // No CDP handle (lease is reported unavailable by the broker) and no live
    // view; judge/screenshot are real, login state is not reused.
    capabilities: { liveView: false, headless: true, cdp: false, screenshots: true, contextReuse: false },
    acquire,
    run,
    release,
    liveView,
    health,
  };
}

function oneLine(e) {
  const msg = e && typeof e === "object" && "message" in e ? e.message : String(e);
  return String(msg).split("\n")[0].slice(0, 300);
}
