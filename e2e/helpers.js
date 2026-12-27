// E2E test helpers: isolated store directories + shared base URL.
//
// The server hosts one shared agent session and resolves its store dirs from
// SESSIONS_STORE_DIR / DOCUMENTS_STORE_DIR (CHAT_HISTORY_STORE_DIR is now only
// the legacy migration source). These helpers create throwaway dirs under
// os.tmpdir() so the suite never touches the user's real sessions-store/ or
// documents-store/.

import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";

// 2026-12-27: platform-store is PostgreSQL-only at runtime; hermetic e2e
// fixtures (the Playwright webServer and specs that spawnTestServer) must opt
// into SQLite explicitly. Set it on the runner process env here so every
// Playwright config and self-booted spec server inherits the same opt-in;
// PW_LIVE targets a deployed service and never spawns a local server.
if (process.env.PW_LIVE !== "1" && !process.env.PLATFORM_ALLOW_SQLITE_TESTS) {
  process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
}

export const E2E_PORT = Number(process.env.E2E_PORT) || 3100;
export const baseURL = `http://127.0.0.1:${E2E_PORT}`;

// Deterministic per-port root so both config load and global teardown can find
// it without passing state between processes. Repo-local on purpose: os.tmpdir()
// is NOT guaranteed to resolve to the same view across the playwright main
// process, workers, and spawned children in every environment — a repo-relative
// path is (cwd is inherited), which matters for specs that open the same
// SQLite file the webServer writes (library MCP child).
function tempStoreRoot() {
  const helperDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(helperDir, "..", `.e2e-store-${E2E_PORT}`);
}

// Create fresh, isolated store directories for a run. Removes any stale
// directory from a previous (possibly crashed) run first. Returns the
// chat/docs/sessions/db paths to pass to the server via env. The db path is a
// throwaway SQLite file (DB_PATH) so the suite never touches the project's real
// data/app.db.
// `subdir` scopes a caller to its own tree under the run root (a spec that
// boots a second server must not share the webServer's stores). A subdir has no
// other user, so it is always prepared fresh; the shared root is not.
// The run's store paths, WITHOUT touching the filesystem. Specs use this to
// read artifacts the running server wrote (e.g. the generated dsh profile):
// spec modules are collected by the playwright runner process, where
// TEST_WORKER_INDEX is unset, so a destructive helper called at module scope
// would delete the live store mid-run — exactly the failure the guard in
// prepareTempStoreDirs exists to prevent.
export function tempStoreDirs({ subdir = "" } = {}) {
  const root = subdir ? path.join(tempStoreRoot(), subdir) : tempStoreRoot();
  return {
    root,
    chat: path.join(root, "chat-history-store"),
    docs: path.join(root, "documents-store"),
    sessions: path.join(root, "sessions-store"),
    db: path.join(root, "app.db"),
    llmProviders: path.join(root, "llm-providers.json"),
    llmDefault: path.join(root, "llm-default.json"),
    dshHome: path.join(root, "dsh-home"),
  };
}

export function prepareTempStoreDirs({ subdir = "" } = {}) {
  const root = subdir ? path.join(tempStoreRoot(), subdir) : tempStoreRoot();
  // Playwright re-evaluates playwright.config.js inside every test worker, so
  // this runs a second time mid-run. Wiping the shared root then deletes the
  // stores the running webServer is still using — most visibly the temp dsh
  // home: the dsh child reads its profile dir on every preset mount, so losing
  // profiles/node_modules there made `set_permission` fail with "Cannot find
  // package '@deepseek-ai/dsh-persona'" (the runner's own call, before the
  // server boots, is the one that prepares). Workers only take the paths.
  if (subdir || process.env.TEST_WORKER_INDEX === undefined) {
    fs.rmSync(root, { recursive: true, force: true });
  }
  const { chat, docs, sessions, db, llmProviders, llmDefault, dshHome } = tempStoreDirs({ subdir });
  // The dsh runtime's own home: profile composition, settings.yaml,
  // .credentials.yaml, and the persisted session logs. Kept per-run so the suite
  // can never rewrite the developer's real ~/.dsh — the e2e env deliberately
  // fakes the LLM baseURL, and a rewritten settings.yaml breaks any server
  // already running against that home (observed: a live dev server's turns began
  // failing with "no API key for provider route") — and never leaves session
  // logs whose ids collide with the developer's own.
  fs.mkdirSync(chat, { recursive: true });
  fs.mkdirSync(docs, { recursive: true });
  fs.mkdirSync(sessions, { recursive: true });
  fs.mkdirSync(dshHome, { recursive: true });
  return { chat, docs, sessions, db, llmProviders, llmDefault, dshHome, root };
}

export function cleanupTempStoreDirs() {
  // A dsh child reaped a beat late can recreate a file mid-walk; rmSync's
  // ENOTEMPTY on the root would then fail the whole run at teardown. Retry
  // instead of losing the suite to a race the teardown cannot control.
  fs.rmSync(tempStoreRoot(), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

// The temp SQLite file path — shared by the webServer env (playwright.config)
// and specs that open the same file (library MCP child, expansion checks).
// Always derive from tempStoreRoot(); never recompute with os.tmpdir().
export function tempDbPath() {
  return path.join(tempStoreRoot(), "app.db");
}

// ── Test-server process management ─────────────────────────────────────────
//
// The implementation lives in scripts/lib/test-server.mjs and is shared with
// the node --test unit lane (fix-unit-lane-process-hygiene): detached
// process-group spawn, the SIGTERM → grace → group-SIGKILL ladder, owner
// exit / SIGINT / SIGTERM hooks, and a $TMPDIR ownership registry whose stale
// entries (owner dead) self-heal on the next run. Keep e2e and scripts on
// this one implementation — the two lanes drifted once and leaked orphans
// for it.
export { spawnTestServer } from "../scripts/lib/test-server.mjs";

// ── Chat-page helpers (React app under /chat/) ────────────────────────────────
//
// The React SPA is the sole frontend. `/` is served by the SPA which routes
// to /chat; Documents/Dashboard are React routes.

// Default the app to English for the test run. The app reads
// localStorage["platform.locale"] at i18n init (before any page script), so
// addInitScript runs early enough. It only sets the key when none is stored, so
// it does NOT fight a locale the test (or a real user) sets afterwards, and a
// later reload re-reads the stored choice instead of being forced back to en.
// This keeps existing text assertions (e.g. status-text -> "Connected") valid
// regardless of the browser's default language.
export async function pinLocaleEn(page) {
  await page.addInitScript(() => {
    try {
      if (!localStorage.getItem("platform.locale")) localStorage.setItem("platform.locale", "en");
      // The first-run tour (add-onboarding-tutorial) is exercised by
      // e2e/onboarding.spec.js with a bare context; every other spec opts out
      // so the coach-mark card never floats over the surface it asserts on.
      localStorage.setItem("onboarding.tour.done", "1");
    } catch { /* ignore */ }
  });
}

// Locale pin WITHOUT the onboarding opt-out marker. Specs that assert on the
// first-run surfaces (questionnaire / guidance) must use this: their stage is
// driven by the server (first-run-onboarding), and the legacy
// `onboarding.tour.done` marker now suppresses onboarding entirely (it maps to
// stage `done`), so setting it would hide the very surface under test.
export async function pinLocaleOnly(page) {
  await page.addInitScript(() => {
    try {
      if (!localStorage.getItem("platform.locale")) localStorage.setItem("platform.locale", "en");
    } catch { /* ignore */ }
  });
}

// Wait until no agent turn is streaming. Uses the e2e build's
// window.__chatStore seam; on a plain prod build (no seam) it resolves
// immediately — best effort only. Tests that send prompts should call this
// before interacting again: while a turn streams, the composer's autogrow
// re-runs every render and Playwright's click stability checks never settle.
export async function waitForIdle(page, timeout = 20000) {
  await page.waitForFunction(
    () => !window.__chatStore || window.__chatStore.getState().isStreaming === false,
    null,
    { timeout },
  );
}

// Navigate to the React chat and wait for the WS to connect.
export async function gotoChat(page) {
  await pinLocaleEn(page);
  await page.goto("/chat/");
  await expect(page.getByTestId("status-text")).toHaveText("Connected", { timeout: 15000 });
  // The status is set on socket open; wait for the server's session sync too.
  // On narrow viewports the desktop rail is intentionally CSS-hidden until the
  // drawer opens, so assert that the row exists rather than that it is visible.
  await expect(page.locator('[data-testid="session-row"]').first()).toHaveCount(1, { timeout: 15000 });
}

// Navigate to the React Documents page and wait for it to render.
export async function gotoDocuments(page) {
  await pinLocaleEn(page);
  await page.goto("/documents");
  await expect(page.getByTestId("documents-page")).toBeVisible({ timeout: 15000 });
}

// Navigate to the React Resources page (openspec: add-resource-library).
export async function gotoResources(page) {
  await pinLocaleEn(page);
  await page.goto("/resources");
  await expect(page.getByTestId("resources-page")).toBeVisible({ timeout: 15000 });
}

// Navigate to the React Knowledge page (was /documents).
export async function gotoKnowledge(page) {
  await pinLocaleEn(page);
  await page.goto("/knowledge");
  await expect(page.getByTestId("documents-page")).toBeVisible({ timeout: 15000 });
}

// Navigate to the Trace list page.
export async function gotoTrace(page) {
  await pinLocaleEn(page);
  await page.goto("/trace");
  await expect(page.getByTestId("trace-page")).toBeVisible({ timeout: 15000 });
}

// Navigate to the React System Status page — now Settings → System Status.
export async function gotoDashboard(page) {
  await openSettings(page, "status");
  await expect(page.getByTestId("system-status-page")).toBeVisible({ timeout: 15000 });
}

// Navigate to the React Agents page (with sub-tabs).
export async function gotoAgents(page, tab) {
  await pinLocaleEn(page);
  const url = tab ? `/agents?tab=${tab}` : "/agents";
  await page.goto(url);
  await expect(page.getByTestId("agents-page")).toBeVisible({ timeout: 15000 });
}

// Open the Settings modal at a given section, by URL.
//
// The single way tests reach a Settings section — deep-linking rather than
// clicking the gear and then the section keeps a spec from breaking every time
// the modal chrome moves. Specs that test the modal's OWN behavior (gear click,
// keyboard shortcut, dismissal) drive it directly instead; that is the point of
// those specs.
//
// Alias slugs (simplify-ia-non-technical): `skills` addresses the merged
// Tools & Skills section, whose canonical slug is `mcp` — the URL keeps the
// alias, the pane reports the canonical section, and the sub-view follows
// the alias.
const SECTION_ALIASES = { skills: "mcp" };
export async function openSettings(page, section = "general") {
  await pinLocaleEn(page);
  await page.goto(`/settings/${section}`);
  const canonical = SECTION_ALIASES[section] ?? section;
  await expect(page.getByTestId("settings-panel")).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("settings-panel")).toHaveAttribute("data-section", canonical);
}

// The extensions surface (MCP servers / skills) left Settings with
// unify-material-market: both now live in the materials market as the 工具 and
// 技能 tabs, and the same ExtensionsPage is mounted there. /settings/mcp and
// /settings/skills still redirect, but they open a SETTINGS PANEL no more — so
// assertions on `settings-panel` could never pass and every spec using these
// helpers sat red for a routing change, not a behaviour change.

// Navigate to the MCP servers surface — materials market → 工具.
export async function gotoMcp(page) {
  await pinLocaleEn(page);
  await page.goto("/agents?tab=tools");
  await expect(page).toHaveURL(/\/agents\?tab=tools/);
  await expect(page.getByTestId("extensions-page")).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("extensions-page")).toHaveAttribute("data-extensions-type", "mcp");
}

// Navigate to the skills surface — materials market → 技能.
export async function gotoSkills(page) {
  await pinLocaleEn(page);
  await page.goto("/agents?tab=skills");
  await expect(page).toHaveURL(/\/agents\?tab=skills/);
  await expect(page.getByTestId("extensions-page")).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("extensions-page")).toHaveAttribute("data-extensions-type", "skills");
}

// Navigate to the React LLM Models page — now Settings → Models.
export async function gotoModels(page) {
  await openSettings(page, "models");
  await expect(page.getByTestId("models-page")).toBeVisible({ timeout: 15000 });
}

// Legacy /extensions URL — must redirect into Settings → MCP.
export async function gotoExtensions(page) {
  await pinLocaleEn(page);
  await page.goto("/extensions");
  // The legacy /extensions address resolves into the materials market's 工具
  // tab (settings-surface), not into a Settings panel.
  await expect(page).toHaveURL(/\/agents\?tab=tools/);
  await expect(page.getByTestId("extensions-page")).toBeVisible({ timeout: 15000 });
}

// The connect cards' home since settings-connect-center.
export async function gotoConnections(page, panel = null) {
  await pinLocaleEn(page);
  await page.goto(`/settings/connections${panel ? `?panel=${panel}` : ""}`);
  await expect(page.getByTestId("settings-section-connections")).toBeVisible({ timeout: 15000 });
}

// The external market is a zone of the skills view's Store tab
// (settings-connect-center): the retired third tab resolves here.
export async function gotoExternalMarket(page) {
  await pinLocaleEn(page);
  // unify-material-market retired the Settings → skills section: those
  // marketplaces moved to the materials market, and /settings/skills now
  // REDIRECTS to /agents?tab=skills. Asserting the old URL could never pass, so
  // this helper — and every spec that used it — sat red for a routing change,
  // not for a behaviour change. The extensions surface itself is unchanged: it
  // is the same ExtensionsPage, mounted inside the skills tab.
  await page.goto("/agents?tab=skills");
  await expect(page).toHaveURL(/\/agents\?tab=skills/);
  await expect(page.getByTestId("extensions-page")).toBeVisible({ timeout: 15000 });
  await page.getByTestId("extensions-tab-market").click();
  await expect(page.getByTestId("market-external-zone")).toBeVisible();
}

// ── Hermetic facet stand-in (pack-install-server-side-manifest) ─────────────
//
// The install endpoint fetches the manifest SERVER-side over the facet
// channel; e2e/facet-stub.js answers that route. Specs seed it directly (the
// browser route-mock and the stub are two planes: browse/detail for the SPA,
// the version GET for the server).

// 4601: 4597 is the search-relay reference service's loopback default and
// 4599 the registry stub — a dev machine may be running the former.
export const E2E_FACET_PORT = Number(process.env.E2E_FACET_PORT) || 4601;
export const E2E_FACET_URL = `http://127.0.0.1:${E2E_FACET_PORT}`;

async function facetControl(path, body) {
  const res = await fetch(`${E2E_FACET_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return res.json();
}

// Seed one pack version the server-side fetch will serve.
export function seedFacetPack(id, version, manifest, { visibility = "public", authorEmail = "creator@e2e.test", mode = "ok" } = {}) {
  return facetControl("/__seed", { id, version, manifest, visibility, authorEmail, mode });
}

// Change an already-seeded version's answer: "ok" | "500" | "no-manifest".
export async function setFacetMode(id, version, mode) {
  const out = await facetControl("/__mode", { id, version, mode });
  if (!out?.ok) throw new Error(`facet stub does not know ${id}@${version}`);
}

export function resetFacetStub() {
  return facetControl("/__reset");
}

// Every data request the stub answered, newest last: { path, headers }.
export async function facetSeen() {
  const res = await fetch(`${E2E_FACET_URL}/__seen`);
  return (await res.json()).seen;
}

// The forwarded identity of the last fetch for a version (decoded), or null.
export async function lastFacetViewer(id, version) {
  const seen = await facetSeen();
  const call = [...seen].reverse().find((s) => s.path === `/api/packs/${id}/versions/${version}`);
  if (!call?.headers?.["x-facet-user"]) return null;
  return JSON.parse(Buffer.from(call.headers["x-facet-user"], "base64url").toString("utf8"));
}

// ── Active agent preset (2026-11-13) ────────────────────────────────────────
// Switching the active preset rewrites BOTH patches through the preset's scope
// (a pack role narrows the MCP surface to what the role declares) and restarts
// the dsh child. That state is deployment-global and survives the spec that set
// it, so any spec that changes it must put it back — otherwise every later file
// reads a narrowed profile. The failure that surfaced this: packs.spec
// subscribes "订阅包" (agentId pack-sub-reviewer); the next catalog sync makes it
// the current preset, and websearch.spec's boot-level test then finds a patch
// with three servers and no websearch — red in a file that never touched packs.
//
// Idempotent on purpose: the server sends current_preset on connect
// (server/ws.js), so a call whose target is already active resolves without
// sending set_preset — no restart. That is what makes it safe in an afterEach
// over a file whose tests mostly did not switch agents.
//
// The CONFIRMATION is authoritative, not the error frame. This helper used to
// reject on any `error` message that arrived after set_preset, which is exactly
// how the leak it now guards against was born (measured 2026-11-13): on a loaded
// runner the dead-LLM stub answers a background turn with 401, the server sends
// `{type:"error"}`, the helper rejected — but set_preset was already in flight
// and DID land. The test failed, its cleanup never restored the preset, and every
// later file read a narrowed profile. An error frame now only shortens the
// deadline; only a missing confirmation is a failure.
export function switchPreset(page, id) {
  return page.evaluate(
    (presetId) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(window.location.origin.replace(/^http/, "ws") + "/");
        let sent = false;
        let seenError = null;
        let timer = null;
        const done = (fn) => {
          clearTimeout(timer);
          ws.close();
          fn();
        };
        timer = setTimeout(() => done(() => reject(new Error(`set_preset(${presetId}) timeout`))), 90_000);
        ws.onmessage = (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.type === "error" && sent && !seenError) {
            // Record it, then give the confirmation a short window of its own:
            // an unrelated turn error must not outlive the switch it landed on,
            // and a genuine switch failure still fails with the server's words.
            seenError = msg.message;
            clearTimeout(timer);
            // A loaded CI runner boots the agent in 30-47s; the confirmation can
            // legitimately take that long after an early background 401, so the
            // post-error window is generous (60s) rather than 15s — 15s turned a
            // slow-but-correct switch into a "no current_preset confirmation"
            // flake (focus-overlay / pack-agent-scoping, 2026-11-28). The overall
            // 90s ceiling still bounds it.
            timer = setTimeout(
              () => done(() => reject(new Error(`${seenError} (no current_preset confirmation)`))),
              60_000,
            );
            return;
          }
          if (msg.type !== "current_preset") return;
          if (msg.id === presetId) {
            done(() => resolve(msg.id));
            return;
          }
          // First non-matching reading is the connect-time state: only now is a
          // switch actually needed.
          if (!sent) {
            ws.send(JSON.stringify({ type: "set_preset", id: presetId }));
            sent = true;
          }
        };
      }),
    id,
  );
}

// Put the runtime back to the built-in preset. Call it from an afterEach in any
// spec that selects a pack/custom role; ignoring the failure keeps cleanup from
// masking the real assertion (a failed restore still shows up as the NEXT file's
// narrowing, which is where it belongs).
export async function restoreStandardPreset(page) {
  await switchPreset(page, "standard").catch(() => {});
}
