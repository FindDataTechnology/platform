#!/usr/bin/env node
/**
 * scripts/workbench-parity.mjs — dual-host parity evidence for workbench-spec/1.
 *
 *   node scripts/workbench-parity.mjs --spec serious-text-board [--structure-only]
 *        [--assert-unsupported-reported] [--evidence <dir>] [--deps <node_modules>]
 *
 * Builds the workbench render fixture (test/render/workbench.tsx) into a temp dir, serves
 * it, loads it twice in headless Chrome — once in the FACET host shell, once in the 壹座
 * shell — and diffs the *structural* snapshot of the `<Workbench>` subtree (tags +
 * `data-workbench-*` / `data-fc` / `data-testid` / `data-gate` attributes; text nodes are
 * ignored because localized copy may differ). A difference fails the run unless it is
 * registered with a reason in `scripts/workbench-parity-allow.json`.
 *
 * `--structure-only` skips screenshots; `--evidence <dir>` writes `workbench-<host>.png`.
 * Exit codes: 0 equal (or every diff registered), 1 diff / assertion failure, 2 setup error.
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name, fallback = null) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};

const spec = value("spec", "serious-text-board");
const structureOnly = flag("structure-only");
const assertUnsupported = flag("assert-unsupported-reported");
const evidenceDir = value("evidence", null);
const forcedState = value("state", null); // "error" | "empty" — evidence for tri-state rendering
const deps = value("deps", process.env.FACET_COMPONENTS_DEPS || "/tmp/fc-demo/node_modules");
const allowFile = path.join(ROOT, "scripts/workbench-parity-allow.json");

const CHROME_CANDIDATES = [
  process.env.CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);
const chrome = CHROME_CANDIDATES.find((candidate) => fs.existsSync(candidate));
if (!chrome) {
  console.error("workbench-parity: Chrome not found (set CHROME=...)");
  process.exit(2);
}
if (!fs.existsSync(path.join(deps, "esbuild"))) {
  console.error(`workbench-parity: deps dir has no esbuild/react: ${deps} (pass --deps <node_modules>)`);
  process.exit(2);
}

/* 1. build fixture */
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-parity-"));
const build = spawnSync(
  process.execPath,
  [
    path.join(ROOT, "packages/facet-components/scripts/render-chart-demo.mjs"),
    "--deps",
    deps,
    "--entry",
    path.join(ROOT, "packages/facet-components/test/render/workbench.tsx"),
    "--out",
    outDir,
  ],
  { encoding: "utf8" }
);
if (build.status !== 0) {
  console.error("workbench-parity: build failed\n" + (build.stderr || build.stdout));
  process.exit(2);
}

/* 2. serve it */
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const file = path.join(outDir, rel);
  if (!file.startsWith(outDir) || !fs.existsSync(file)) {
    res.writeHead(404).end("not found");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const pageUrl = (host) =>
  `http://127.0.0.1:${port}/index.html?host=${host}&spec=${encodeURIComponent(spec)}${forcedState ? `&state=${encodeURIComponent(forcedState)}` : ""}`;

/* 3. headless chrome helpers — async on purpose: the in-process server must keep
   serving while Chrome runs, so spawnSync would deadlock the event loop. */
function runChrome(extraArgs, targetUrl) {
  return new Promise((resolve, reject) => {
    const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-chrome-"));
    const child = spawn(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--virtual-time-budget=6000", `--user-data-dir=${userDir}`, ...extraArgs, targetUrl], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("chrome timed out after 60s"));
    }, 60_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      fs.rmSync(userDir, { recursive: true, force: true });
      resolve({ status, stdout, stderr });
    });
  });
}

/** Extract the outerHTML of the element carrying `data-testid="facet-workbench"`. */
function extractWorkbench(html) {
  const start = html.search(/<div[^>]*data-testid="facet-workbench"/);
  if (start === -1) return null;
  const tagRe = /<(\/)?([a-zA-Z0-9-]+)([^>]*?)(\/)?>/g;
  tagRe.lastIndex = start;
  let depth = 0;
  // 显式 for(;;) + 循环头取一次 match：`while ((m = re.exec(...)))` 是 biome 的
  // noAssignInExpressions（赋值藏在表达式里，读的人分不清副作用）。
  for (;;) {
    const match = tagRe.exec(html);
    if (!match) break;
    const [, closing, rawName, , selfClose] = match;
    const name = rawName.toLowerCase();
    const voidTag = ["img", "br", "hr", "input", "meta", "link"].includes(name);
    if (closing) {
      depth -= 1;
      if (depth === 0) return html.slice(start, tagRe.lastIndex);
    } else if (!selfClose && !voidTag) {
      depth += 1;
    } else if (depth === 0 && (selfClose || voidTag)) {
      return html.slice(start, tagRe.lastIndex);
    }
  }
  return null;
}

const STRUCTURAL_ATTR = /^(data-workbench-[a-z-]+|data-widget-type|data-widget-status|data-fc|data-testid|data-gate|data-status|data-tone|data-node-id|data-host-nav)$/;

/** Tolerant HTML → list of "indent<tag attrs>" lines (no text nodes). */
function structureLines(html) {
  const lines = [];
  const tagRe = /<(\/)?([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)(\/)?>/g;
  let depth = 0;
  for (;;) {
    const match = tagRe.exec(html);
    if (!match) break;
    const [, closing, rawName, rawAttrs, selfClose] = match;
    const name = rawName.toLowerCase();
    if (closing) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    const attrs = [];
    const attrRe = /([a-zA-Z0-9:-]+)(?:="([^"]*)")?/g;
    for (;;) {
      const attr = attrRe.exec(rawAttrs ?? "");
      if (!attr) break;
      const [, key, val] = attr;
      if (!STRUCTURAL_ATTR.test(key)) continue;
      attrs.push(val === undefined ? key : `${key}=${val}`);
    }
    attrs.sort();
    lines.push(`${"  ".repeat(depth)}<${name}${attrs.length ? " " + attrs.join(" ") : ""}>`);
    const voidTag = ["img", "br", "hr", "input", "meta", "link"].includes(name);
    if (!selfClose && !voidTag) depth += 1;
  }
  return lines;
}

const snapshots = {};
try {
  for (const host of ["facet", "yizuo"]) {
    const dom = await runChrome(["--dump-dom"], pageUrl(host));
    if (dom.status !== 0) {
      console.error(`workbench-parity: chrome dump-dom failed for host=${host}: ${(dom.stderr || "").slice(0, 400)}`);
      process.exit(2);
    }
    const subtree = extractWorkbench(dom.stdout);
    if (!subtree) {
      console.error(`workbench-parity: [data-testid="facet-workbench"] not found in host=${host} DOM`);
      process.exit(1);
    }
    snapshots[host] = { subtree, lines: structureLines(subtree) };
  }
  if (evidenceDir && !structureOnly) {
    fs.mkdirSync(evidenceDir, { recursive: true });
    for (const host of ["facet", "yizuo"]) {
      const shot = path.join(evidenceDir, `workbench-${host}${forcedState ? `-${forcedState}` : ""}.png`);
      const result = await runChrome(["--window-size=1280,2200", `--screenshot=${shot}`], pageUrl(host));
      console.log(`screenshot ${host}: ${result.status === 0 && fs.existsSync(shot) ? shot : "FAILED"}`);
    }
  }
} finally {
  server.close();
}

/* 4. diff */
const a = snapshots.facet.lines;
const b = snapshots.yizuo.lines;
const allow = fs.existsSync(allowFile) ? JSON.parse(fs.readFileSync(allowFile, "utf8")).allow ?? [] : [];
const allowFor = (line) => allow.find((entry) => entry.line === line.trim() && typeof entry.reason === "string" && entry.reason.trim().length > 0);

const diffs = [];
const max = Math.max(a.length, b.length);
for (let index = 0; index < max; index += 1) {
  if (a[index] === b[index]) continue;
  const line = `#${index + 1} facet=${JSON.stringify(a[index] ?? null)} yizuo=${JSON.stringify(b[index] ?? null)}`;
  diffs.push({ line, registered: a[index] ? allowFor(a[index]) : undefined });
}

const report = {
  spec,
  hosts: ["facet", "yizuo"],
  structureLines: { facet: a.length, yizuo: b.length },
  identical: diffs.length === 0,
  diffs,
};

let failed = false;
if (diffs.length) {
  const unregistered = diffs.filter((d) => !d.registered);
  if (unregistered.length) {
    failed = true;
    console.error(`✗ workbench parity: ${unregistered.length} unregistered structure diff(s)`);
    for (const d of unregistered) console.error("  " + d.line);
  } else {
    console.log(`✓ workbench parity: ${diffs.length} diff(s), all registered with reasons`);
  }
} else {
  console.log(`✓ workbench parity: ${spec} 两宿主结构一致（${a.length} 个结构行）`);
}

if (assertUnsupported) {
  const anyUnsupportedFacet = snapshots.facet.subtree.includes("data-workbench-unsupported=");
  const anyUnsupportedYizuo = snapshots.yizuo.subtree.includes("data-workbench-unsupported=");
  if (!anyUnsupportedFacet || !anyUnsupportedYizuo) {
    console.error(`✗ unsupported widget not reported in both hosts (facet=${anyUnsupportedFacet} yizuo=${anyUnsupportedYizuo})`);
    failed = true;
  } else {
    console.log("✓ unsupported widget present in both hosts:");
    for (const host of ["facet", "yizuo"]) {
      const found = [...snapshots[host].subtree.matchAll(/data-workbench-unsupported="([^"]+)"/g)].map((m) => m[1]);
      console.log(`  ${host}: ${[...new Set(found)].join(", ")}`);
    }
  }
}

const reportFile = path.join(os.tmpdir(), `workbench-parity-${spec}.json`);
fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
console.log(`report: ${reportFile}`);
process.exit(failed ? 1 : 0);
