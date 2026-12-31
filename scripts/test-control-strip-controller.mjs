#!/usr/bin/env node
// ControlStrip controller seam — openspec: unify-conversation-surface 2.7.
//
// The kit component must render from an injected controller, not the 壹座
// store singleton. Two claims:
//   1. source gate — ControlStrip.tsx imports neither useChatStore nor useAuthStore;
//   2. behaviour — the same component renders different host state when the
//      injected controller differs (models, permission, websearch, meter).
//
//   node --test scripts/test-control-strip-controller.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const webDir = path.join(root, "web");
const esbuildBin = path.join(webDir, "node_modules", ".bin", "esbuild");
const skip = existsSync(esbuildBin) ? false : "web/node_modules not installed (esbuild missing) — run `npm --prefix web ci`";

const stripSrc = readFileSync(path.join(webDir, "src/components/chat-kit/ControlStrip.tsx"), "utf8");
const hookSrc = readFileSync(path.join(webDir, "src/hooks/useControlStripController.ts"), "utf8");
const composerSrc = readFileSync(path.join(webDir, "src/components/chat-kit/Composer.tsx"), "utf8");

// ── source gate ──────────────────────────────────────────────────────────────

test("the kit component no longer imports the store singleton", () => {
  assert.doesNotMatch(stripSrc, /import\s*\{[^}]*\buseChatStore\b/, "ControlStrip must not import useChatStore");
  assert.doesNotMatch(stripSrc, /\buseChatStore\s*\(/, "ControlStrip must not call useChatStore");
  assert.doesNotMatch(stripSrc, /@\/hooks\/useAuth/, "ControlStrip must not import the auth store");
  assert.match(stripSrc, /controller: ControlStripController/, "ControlStrip takes an injected controller");
  // Type-only platform import is allowed; a value import of the store is not.
  assert.doesNotMatch(stripSrc, /import\s*\{[^}]*savePersonalModel[^}]*\}\s*from\s*["']@platform\/core/, "savePersonalModel rides the controller");
});

test("壹座 binds the store exactly once, in the adapter hook", () => {
  assert.match(hookSrc, /useChatStore/, "the adapter projects useChatStore");
  assert.match(hookSrc, /export function useControlStripController/, "adapter is a hook");
  assert.match(composerSrc, /useControlStripController\(\)/, "Composer calls the adapter");
  assert.match(composerSrc, /controller=\{controlStrip\}/, "Composer injects it into ControlStrip");
});

// ── render gate ──────────────────────────────────────────────────────────────

const ENTRY = `
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import zhCN from "./src/locales/zh-CN/common.json";
import { ControlStrip } from "./src/components/chat-kit/ControlStrip";

const base = {
  status: "connected",
  models: [{ id: "deepseek-a", provider: "deepseek", contextWindow: 1000, reasoningEfforts: ["low", "high"] }],
  currentModel: "deepseek-a",
  currentEffort: "low",
  currentWorkspace: "/work/demo",
  workspaceRecents: ["/work/demo", "/work/other"],
  pendingConfig: null,
  setPendingConfig: () => {},
  isStreaming: false,
  hasTurns: true,
  ctxTokens: 500,
  permissionOptions: [
    { name: "workspace-write", label: "write" },
    { name: "danger-full-access", label: "full" },
  ],
  currentPermission: "workspace-write",
  userBindings: { model: { source: "personal" } },
  runtimePending: false,
  liveControl: { modelSet: true, toolGate: true },
  websearchEnabled: true,
  ssoConfigured: false,
  savePersonalModel: async () => ({ pending: false }),
};

const render = (controller) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <ControlStrip controller={controller} send={() => {}} onOpenCommands={() => {}} onAttach={() => {}} />
    </MemoryRouter>,
  );

async function main() {
  await i18next.use(initReactI18next).init({
    lng: "zh-CN",
    fallbackLng: false,
    defaultNS: "common",
    resources: { "zh-CN": { common: zhCN } },
    interpolation: { escapeValue: false },
  });
  const out = {
    a: render(base),
    b: render({ ...base, currentModel: "deepseek-b", models: [{ id: "deepseek-b" }], websearchEnabled: false, liveControl: { modelSet: true, toolGate: false }, ctxTokens: 0 }),
  };
  process.stdout.write("---RENDERCHECK---" + JSON.stringify(out));
}

main();
`;

let rendered = null;
function render() {
  if (rendered) return rendered;
  const entry = path.join(webDir, `.test-control-strip-render-${process.pid}.tsx`);
  const dir = mkdtempSync(path.join(tmpdir(), "control-strip-render-"));
  const bundle = path.join(dir, "bundle.cjs");
  try {
    writeFileSync(entry, ENTRY, "utf8");
    execFileSync(
      esbuildBin,
      [entry, "--bundle", "--platform=node", "--format=cjs", "--loader:.json=json", `--outfile=${bundle}`, "--log-level=error",
        "--define:import.meta.glob=__tideImportGlob",
        "--banner:js=globalThis.__tideImportGlob = () => ({});"],
      { cwd: webDir, stdio: "inherit" },
    );
    const stdout = execFileSync(process.execPath, [bundle], { encoding: "utf8", maxBuffer: 64 << 20 });
    const marker = "---RENDERCHECK---";
    rendered = JSON.parse(stdout.slice(stdout.indexOf(marker) + marker.length));
    return rendered;
  } finally {
    rmSync(entry, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

test("renders from an injected controller — different state, same component", { skip }, () => {
  const { a, b } = render();
  assert.match(a, /data-testid="composer-control-strip"/);
  assert.match(a, /deepseek-a/);
  assert.doesNotMatch(a, /deepseek-b/);
  assert.match(b, /deepseek-b/);
  assert.notEqual(a, b, "host state must flow through the controller");
  // Left cluster: the permission chip appears from the injected roster.
  assert.match(a, /data-testid="strip-permission"/);
  // Right cluster: websearch is gated by the injected liveControl, and the
  // context meter is computed from the injected ctxTokens.
  assert.match(a, /data-testid="strip-websearch"/);
  assert.doesNotMatch(b, /data-testid="strip-websearch"/);
  assert.match(a, /data-testid="strip-context-meter"/);
  assert.doesNotMatch(b, /data-testid="strip-context-meter"/);
});
