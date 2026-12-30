// §1.2 injection proof: ChatHeader renders from an INJECTED slice, with no
// module singleton store in sight.
//
// Two slices are rendered in the same process. If the header read a store,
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
// react/react-dom live only in web/node_modules; they are not ancestors of this
// package, so ask esbuild and the render process to look there explicitly.
const webNodeModules = path.join(pkgDir, "../../web/node_modules");

const ENTRY = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatHeader } from "../src/index";

const html = (slice, extra = {}) =>
  renderToStaticMarkup(createElement(ChatHeader, { slice, ...extra }));

console.log(JSON.stringify({
  empty: html({ title: null }),
  alpha: html({ title: "Alpha", presetLabel: "研究" }),
  beta: html(
    { title: "Beta", presetLabel: "写作" },
    { boundCluster: { name: "prod", title: "集群 prod" }, onOpenMenu: () => {}, onRename: () => {} },
  ),
}));
`;

test("ChatHeader renders each injected slice (no store)", { skip }, () => {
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
    const { empty, alpha, beta } = JSON.parse(
      execFileSync(process.execPath, [out], { encoding: "utf8", env: { ...process.env, NODE_PATH: webNodeModules } }),
    );

    // No active session → no header.
    assert.equal(empty, "");
    // Slice A: title + read-only preset label, no cluster, no menu.
    assert.match(alpha, /data-testid="chat-header-title"/);
    assert.match(alpha, /Alpha/);
    assert.match(alpha, /研究/);
    assert.doesNotMatch(alpha, /data-testid="chat-header-cluster"/);
    assert.doesNotMatch(alpha, /data-testid="chat-header-overflow"/);
    // Slice B: same component, different injected slice → cluster + menu.
    assert.match(beta, /Beta/);
    assert.match(beta, /写作/);
    assert.match(beta, /data-testid="chat-header-cluster"/);
    assert.match(beta, /prod/);
    assert.match(beta, /data-testid="chat-header-overflow"/);
    // The two renders differ only because the slice was injected.
    assert.notEqual(alpha, beta);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ChatHeader imports no host store", () => {
  const body = readFileSync(path.join(pkgDir, "src/ChatHeader.tsx"), "utf8");
  assert.doesNotMatch(body, /useChatStore|@platform\/core|zustand/, "ChatHeader must not reach for a host store");
});
