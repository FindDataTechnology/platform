// §1.2 injection proof: UserTurn renders from INJECTED props, with no module
// singleton store and no host i18n/icon dependency.
//
// Two renders with different labels/text happen in one process. If the
// component read a host store or the i18n bundle, both would agree; they must
// not.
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
import { UserTurn } from "../src/index";

const html = (props) => renderToStaticMarkup(createElement(UserTurn, props));

console.log(JSON.stringify({
  plain: html({ text: "hello there" }),
  editable: html({ text: "edit me", onEdit: () => {}, labels: { editResend: "重新编辑" } }),
  summary: html({ text: "3 tasks", taskSummary: true, labels: { taskSummary: "任务摘要" } }),
}));
`;

test("UserTurn renders injected text/labels (no store, no i18n)", { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-userturn-"));
  try {
    const entry = path.join(pkgDir, "test", `.userturn-entry-${process.pid}.tsx`);
    const out = path.join(dir, "userturn.cjs");
    writeFileSync(entry, ENTRY);
    try {
      execFileSync(
        esbuildBin,
        [entry, "--bundle", "--platform=node", "--format=cjs", "--jsx=automatic", "--log-level=error", `--outfile=${out}`],
        { cwd: pkgDir, stdio: "pipe", env: { ...process.env, NODE_PATH: webNodeModules } },
      );
    } finally {
      rmSync(entry, { force: true });
    }
    const { plain, editable, summary } = JSON.parse(
      execFileSync(process.execPath, [out], { encoding: "utf8", env: { ...process.env, NODE_PATH: webNodeModules } }),
    );

    // Plain: a user bubble, no edit affordance.
    assert.match(plain, /data-testid="turn-user"/);
    assert.match(plain, /fd-bubble-user/);
    assert.match(plain, /hello there/);
    assert.doesNotMatch(plain, /turn-edit/);

    // Editable: same bubble plus the edit button, labelled from injected props.
    assert.match(editable, /data-testid="turn-edit"/);
    assert.match(editable, /aria-label="重新编辑"/);
    assert.match(editable, /edit me/);

    // Task summary: task-authored variant, never a user bubble, never editable.
    assert.match(summary, /data-testid="turn-task-summary"/);
    assert.match(summary, /任务摘要/);
    assert.match(summary, /3 tasks/);
    assert.doesNotMatch(summary, /fd-bubble-user/);
    assert.doesNotMatch(summary, /turn-edit/);

    // Renders differ only because props were injected.
    assert.notEqual(plain, editable);
    assert.notEqual(editable, summary);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UserTurn imports no host store or i18n", () => {
  const body = readFileSync(path.join(pkgDir, "src/UserTurn.tsx"), "utf8");
  assert.doesNotMatch(body, /useChatStore|@platform\/core|zustand|react-i18next|lucide-react/, "UserTurn must stay host-agnostic");
});
