// §1.1/§2.3 loader proof: SiteCopilot is a host-agnostic one-line mount.
//
// SOURCE — it must not import react-router-dom, an i18n singleton or a host
// store; navigation arrives through injected `navigate`/`location` props.
// RENDER — mounting it with a router-less host renders no node and does not
// throw (the effect only touches a browser; SSR stops at `null`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, "..");
const read = (rel) => readFileSync(path.join(pkgDir, rel), "utf8");
const esbuildBin = [
  path.join(pkgDir, "node_modules", ".bin", "esbuild"),
  path.join(pkgDir, "../../web/node_modules/.bin/esbuild"),
].find(existsSync);
const skip = esbuildBin ? false : "esbuild missing — run `npm --prefix web ci` (chat-kit has no own install)";
const webNodeModules = path.join(pkgDir, "../../web/node_modules");

const ENTRY = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SiteCopilot } from "../src/index";

const html = (extra) =>
  renderToStaticMarkup(
    createElement(SiteCopilot, {
      line: "zhesi",
      lineName: "哲思",
      origin: "https://wanxing.example",
      navTargets: ["/docs"],
      navigate: () => {},
      location: { pathname: "/docs", hash: "" },
      ...extra,
    }),
  );

console.log(JSON.stringify({ defaulted: html({}), disabled: html({ enabled: false }) }));
`;

test("SiteCopilot imposes no router, i18n or store on the host", () => {
  const body = read("src/SiteCopilot.tsx");
  assert.doesNotMatch(body, /react-router-dom|useNavigate|useLocation/, "must use injected navigate/location, not a router");
  assert.doesNotMatch(body, /react-i18next|i18next|useTranslation/, "must not read an i18n singleton");
  assert.doesNotMatch(body, /useChatStore|zustand|@platform\/core/, "must not reach for a host store");
  const index = read("src/index.ts");
  assert.match(index, /export \{ SiteCopilot \}/, "SiteCopilot must be a published export");
});

test("SiteCopilot renders nothing for a router-less host", { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-copilot-"));
  try {
    const entry = path.join(pkgDir, "test", `.copilot-entry-${process.pid}.tsx`);
    const out = path.join(dir, "copilot.cjs");
    writeFileSync(entry, ENTRY);
    try {
      execFileSync(
        esbuildBin,
        [entry, "--bundle", "--platform=node", "--format=cjs", "--jsx=automatic", "--log-level=error", `--outfile=${out}`],
        { cwd: pkgDir, env: { ...process.env, NODE_PATH: webNodeModules }, stdio: "pipe" },
      );
    } finally {
      rmSync(entry, { force: true });
    }
    const { defaulted, disabled } = JSON.parse(
      execFileSync(process.execPath, [out], { encoding: "utf8", env: { ...process.env, NODE_PATH: webNodeModules } }),
    );
    assert.equal(defaulted, "");
    assert.equal(disabled, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
