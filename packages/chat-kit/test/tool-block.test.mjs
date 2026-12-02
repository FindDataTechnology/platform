// §1.2 injection proof: ToolBlock renders from INJECTED props, with no module
// singleton store, no host fetch and no host i18n/icon dependency.
//
// Blocks with different state/name render in one process. If the component
// read a host store or ran the annotation fetch, every render would agree;
// they must not.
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
import { ToolBlock } from "../src/index";

const html = (props) => renderToStaticMarkup(createElement(ToolBlock, { onToggle: () => {}, ...props }));

console.log(JSON.stringify({
  running: html({
    block: { name: "web_search", state: "running", open: true, args: { q: "hi" }, partial: "typing" },
    labels: { statusRunning: "运行中", input: "输入", partial: "部分" },
  }),
  done: html({
    block: { name: "todo_write", state: "done", open: true, result: { ok: true } },
    renderName: (name) => "计划已更新",
  }),
  error: html({
    block: { name: "fetch", state: "error", open: true, result: "boom" },
    labels: { statusError: "错误", outputError: "错误输出" },
  }),
  closed: html({ block: { name: "read_file", state: "done", open: false, result: "hidden" } }),
  special: html({ block: { name: "cron_create", state: "done" }, renderSpecial: () => "CRON_CARD" }),
}));
`;

test("ToolBlock renders injected block state/labels (no store, no fetch)", { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-toolblock-"));
  try {
    const entry = path.join(pkgDir, "test", `.toolblock-entry-${process.pid}.tsx`);
    const out = path.join(dir, "toolblock.cjs");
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
    const { running, done, error, closed, special } = JSON.parse(
      execFileSync(process.execPath, [out], { encoding: "utf8", env: { ...process.env, NODE_PATH: webNodeModules } }),
    );

    // Running + open: injected name/state/labels, args + partial sections,
    // no output section yet.
    assert.match(running, /data-tool-name="web_search"/);
    assert.match(running, /data-tool-state="running"/);
    assert.match(running, /data-open="true"/);
    assert.match(running, /运行中/);
    assert.match(running, /输入/);
    assert.match(running, /部分/);
    assert.doesNotMatch(running, /输出/);

    // Done: injected renderName replaces the raw name; output section shows.
    assert.match(done, /data-tool-state="done"/);
    assert.match(done, /计划已更新/);
    assert.doesNotMatch(done, /<code>todo_write<\/code>/);
    assert.match(done, /Output/);
    assert.match(done, /&quot;ok&quot;: true/);

    // Error: error status + error-output label + error styling.
    assert.match(error, /data-tool-state="error"/);
    assert.match(error, /错误/);
    assert.match(error, /错误输出/);
    assert.match(error, /fd-tool-pre-error/);

    // Closed: no body rendered.
    assert.match(closed, /data-open="false"/);
    assert.doesNotMatch(closed, /fd-tool-body/);
    assert.doesNotMatch(closed, /<pre/);

    // renderSpecial takes over rendering entirely.
    assert.equal(special, "CRON_CARD");

    // Renders differ only because props were injected.
    assert.notEqual(running, done);
    assert.notEqual(done, error);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ToolBlock imports no host store, fetch, i18n or icons", () => {
  const body = readFileSync(path.join(pkgDir, "src/ToolBlock.tsx"), "utf8");
  assert.doesNotMatch(
    body,
    /useChatStore|@platform\/core|zustand|react-i18next|lucide-react|usePreviewStore|fetch\(/,
    "ToolBlock must stay host-agnostic",
  );
});
