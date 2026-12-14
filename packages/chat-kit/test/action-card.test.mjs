// §1.2 injection proof: ActionCard renders from an INJECTED proposal + labels,
// with no module store, router or i18n singleton in sight.
//
// Two proposals are rendered in the same process. If the card read a store the
// renders would agree; they must not. The transport is a plain object here —
// nothing calls fetch.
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
import { ActionCard } from "../src/index";

const transport = {
  approve: async () => ({ ok: true, state: "executed", resultSummary: "done" }),
  reject: async () => ({ ok: true, state: "rejected" }),
};
const labels = { states: { executed: "DONE" }, confirm: "Go", userFillTitle: "Fill these" };
const base = { impact: "send mail", risk: "write", target: "any", tier: "auto" };

const html = (proposal) =>
  renderToStaticMarkup(createElement(ActionCard, { proposal, transport, labels }));

console.log(JSON.stringify({
  pending: html({
    ...base, proposalId: "aaaaaaaa1111", state: "pending",
    userFilledArgs: [{ key: "subject", label: "Subject", kind: "text", required: true }],
  }),
  executed: html({
    ...base, proposalId: "bbbbbbbb2222", state: "executed", resultSummary: "sent 3 messages",
  }),
}));
`;

test("ActionCard renders each injected proposal (no store)", { skip }, () => {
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
    const { pending, executed } = JSON.parse(
      execFileSync(process.execPath, [out], { encoding: "utf8", env: { ...process.env, NODE_PATH: webNodeModules } }),
    );

    // Pending: injected confirm/cancel affordances + the host-supplied field label.
    assert.match(pending, /data-testid="action-card-pending"/);
    assert.match(pending, /data-testid="action-confirm"/);
    assert.match(pending, />Go</);
    assert.match(pending, /data-testid="action-user-fill"/);
    assert.match(pending, /Fill these/);
    assert.match(pending, /data-testid="action-field-subject"/);
    assert.doesNotMatch(pending, /data-testid="action-card-summary"/);

    // Executed: same component, different injected proposal → summary, no buttons.
    assert.match(executed, /data-testid="action-card-executed"/);
    assert.match(executed, /DONE/);
    assert.match(executed, /data-testid="action-card-summary"/);
    assert.match(executed, /sent 3 messages/);
    assert.doesNotMatch(executed, /data-testid="action-confirm"/);

    // The two renders differ only because the proposal was injected.
    assert.notEqual(pending, executed);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ActionCard imports no host store, router or i18n", () => {
  const body = readFileSync(path.join(pkgDir, "src/ActionCard.tsx"), "utf8");
  assert.doesNotMatch(body, /useChatStore|@platform\/core|zustand|react-router|useNavigate|useTranslation|react-i18next/, "ActionCard must not reach for host singletons");
  assert.doesNotMatch(body, /\bfetch\(/, "ActionCard must take its transport injected, not call fetch");
});
