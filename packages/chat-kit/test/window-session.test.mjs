// WindowSession + Try (§1.1 conversation-window / conversation-trial specs).
//
// The builder is the trust boundary: invalid enum values and non-semantic
// theme tokens throw instead of silently degrading, unknown identity becomes
// anonymous, and unavailable quota stays explicit (never a fake zero).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { buildWindowSession, Try } from "../src/index";

const capture = (fn) => {
  try { return { ok: true, value: fn() }; }
  catch (error) { return { ok: false, error: String(error && error.message) }; }
};

console.log(JSON.stringify({
  defaulted: buildWindowSession({ placement: "embedded" }),
  full: buildWindowSession({
    placement: "launcher",
    identityKind: "tenant",
    quotaSource: "tenant-pool",
    trialEligible: true,
    theme: { tokens: { "--fd-chat-accent": "#3366ff" }, colorScheme: "dark" },
    hostBar: { label: "哲思", href: "https://example.test" },
  }),
  badPlacement: capture(() => buildWindowSession({ placement: "popup" })),
  badQuota: capture(() => buildWindowSession({ placement: "inline", quotaSource: "guess" })),
  badToken: capture(() => buildWindowSession({ placement: "inline", theme: { tokens: { accent: "#fff" } } })),
  badScheme: capture(() => buildWindowSession({ placement: "inline", theme: { colorScheme: "auto" } })),
  tryFull: Try({ kind: "pack", id: "  pack-1 " }, "  ctx  ", "  hello  "),
  tryEmpty: Try({ kind: "team", id: "t1" }, null, null),
  badKind: capture(() => Try({ kind: "nope", id: "x" })),
  missingId: capture(() => Try({ kind: "agent", id: "   " })),
}));
`;

test("WindowSession + Try builders validate and normalize", { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-window-"));
  try {
    const entry = path.join(pkgDir, "test", `.window-entry-${process.pid}.ts`);
    const out = path.join(dir, "window.cjs");
    writeFileSync(entry, ENTRY);
    try {
      execFileSync(
        esbuildBin,
        [entry, "--bundle", "--platform=node", "--format=cjs", "--log-level=error", `--outfile=${out}`],
        { cwd: pkgDir, stdio: "pipe", env: { ...process.env, NODE_PATH: webNodeModules } },
      );
    } finally {
      rmSync(entry, { force: true });
    }
    const r = JSON.parse(execFileSync(process.execPath, [out], { encoding: "utf8" }));

    // Unknown identity is anonymous; unavailable quota stays unavailable.
    assert.deepEqual(r.defaulted, {
      placement: "embedded",
      identityKind: "anonymous",
      quotaSource: "unavailable",
      trialEligible: false,
      theme: { tokens: {} },
    });
    assert.equal(r.full.identityKind, "tenant");
    assert.equal(r.full.quotaSource, "tenant-pool");
    assert.equal(r.full.trialEligible, true);
    assert.deepEqual(r.full.theme, { tokens: { "--fd-chat-accent": "#3366ff" }, colorScheme: "dark" });
    assert.deepEqual(r.full.hostBar, { label: "哲思", href: "https://example.test" });

    // Invalid values are refused, not coerced.
    assert.equal(r.badPlacement.ok, false);
    assert.equal(r.badQuota.ok, false);
    assert.equal(r.badToken.ok, false);
    assert.equal(r.badScheme.ok, false);
    assert.equal(r.badKind.ok, false);
    assert.equal(r.missingId.ok, false);

    // Try trims and keeps firstPrompt prefilled (intent only).
    assert.deepEqual(r.tryFull, {
      target: { kind: "pack", id: "pack-1" },
      context: "ctx",
      firstPrompt: "hello",
    });
    assert.deepEqual(r.tryEmpty, { target: { kind: "team", id: "t1" }, context: "", firstPrompt: "" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
