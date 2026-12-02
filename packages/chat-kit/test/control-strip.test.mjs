// §1.2 injection proof: ControlStrip renders from an INJECTED controller +
// labels, with no module store, router, i18n singleton or icon package.
//
// Two controllers are rendered in the same process. If the strip read a store
// both renders would agree; they must not.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, "..");
const esbuildBin = [
  path.join(pkgDir, "node_modules", ".bin", "esbuild"),
  path.join(pkgDir, "../../web/node_modules/.bin/esbuild"),
].find(existsSync);
const skip = esbuildBin ? false : "esbuild missing — run `npm --prefix web ci` (chat-kit has no own install)";
const webNodeModules = path.join(pkgDir, "../../web/node_modules");

const ENTRY = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ControlStrip } from "../src/index";

const noop = () => {};
const base = {
  send: noop,
  onOpenCommands: noop,
  onAttach: noop,
  trailing: createElement("span", { "data-testid": "send-slot" }, "SEND"),
};

const connected = {
  status: "connected",
  models: [
    { id: "m1", provider: "p1", contextWindow: 1000, reasoningEfforts: ["low", "high"] },
    { id: "m2", provider: "p2" },
  ],
  currentModel: "m1",
  currentEffort: "high",
  currentWorkspace: "/work/alpha",
  workspaceRecents: ["/work/beta"],
  pendingConfig: null,
  setPendingConfig: noop,
  isStreaming: false,
  hasTurns: true,
  ctxTokens: 750,
  permissionOptions: [{ name: "read-only", label: "raw-readonly" }],
  currentPermission: "read-only",
  userBindings: null,
  runtimePending: false,
  liveControl: { modelSet: true, toolGate: true },
  websearchEnabled: true,
  ssoConfigured: false,
  savePersonalModel: async () => ({}),
};

const disconnected = {
  ...connected,
  status: "disconnected",
  models: [],
  currentModel: null,
  currentEffort: null,
  currentWorkspace: null,
  workspaceRecents: [],
  ctxTokens: 0,
  permissionOptions: [],
  currentPermission: null,
  liveControl: { modelSet: false, toolGate: false },
  websearchEnabled: false,
};

const html = (controller, extra = {}) =>
  renderToStaticMarkup(createElement(ControlStrip, { controller, ...base, ...extra }));

console.log(JSON.stringify({
  connected: html(connected),
  disconnected: html(disconnected),
  withVoice: html(connected, { onVoiceFile: noop, pickWorkdir: async () => null }),
}));
`;

test("ControlStrip renders each injected controller (no store)", { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-render-"));
  try {
    const entry = path.join(pkgDir, "test", `.render-entry-${process.pid}.tsx`);
    const out = path.join(dir, "render.cjs");
    writeFileSync(entry, ENTRY);
    try {
      execFileSync(esbuildBin, [entry, "--bundle", "--platform=node", "--format=cjs", "--jsx=automatic", "--log-level=error", `--outfile=${out}`], {
        cwd: pkgDir,
        env: { ...process.env, NODE_PATH: webNodeModules },
        stdio: "pipe",
      });
    } finally {
      rmSync(entry, { force: true });
    }
    const { connected: a, disconnected: b, withVoice } = JSON.parse(
      execFileSync(process.execPath, [out], { encoding: "utf8", env: { ...process.env, NODE_PATH: webNodeModules } }),
    );

    // Connected: every runtime affordance is present and reflects the slice.
    assert.match(a, /data-testid="composer-control-strip"/);
    assert.match(a, /data-testid="strip-plus"/);
    assert.match(a, /data-testid="strip-permission"/);
    assert.match(a, /Read only/);
    assert.match(a, /data-testid="strip-websearch"/);
    assert.match(a, /data-testid="strip-context-meter"/);
    assert.match(a, /75%/);
    assert.match(a, /data-testid="strip-model"/);
    assert.match(a, />m1</);
    assert.match(a, /data-testid="strip-effort"/);
    assert.match(a, /data-testid="strip-more"/);
    assert.match(a, /data-testid="send-slot"/);

    // Disconnected: same component, different injected controller → disabled
    // plus trigger, no permission chip, no websearch, no meter, no model value.
    assert.match(b, /<button[^>]*disabled[^>]*data-testid="strip-plus"/);
    assert.doesNotMatch(b, /data-testid="strip-permission"/);
    assert.doesNotMatch(b, /data-testid="strip-websearch"/);
    assert.doesNotMatch(b, /data-testid="strip-context-meter"/);
    assert.doesNotMatch(b, /data-testid="strip-effort"/);
    assert.match(b, /No model/);

    // The two renders differ only because the controller was injected.
    assert.notEqual(a, b);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ControlStrip imports no host store, router, i18n or icons", () => {
  const body = readFileSync(path.join(pkgDir, "src/ControlStrip.tsx"), "utf8");
  assert.doesNotMatch(
    body,
    /useChatStore|@platform\/core|zustand|react-router|useNavigate|useTranslation|react-i18next|lucide/,
    "ControlStrip must not reach for host singletons",
  );
});
