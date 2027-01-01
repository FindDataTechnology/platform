#!/usr/bin/env node
// Smoke-test the real dashboard evidence-bundle read face against one bundle:
// starts registerTideOverviewRoutes() in-process with FACET_EVIDENCE_DIR=root,
// requests the customer projection, then downloads every customer-visible
// artifact through the returned /api/tide/evidence URL and checks its bytes.
//
//   node scripts/verify-evidence-bundle-smoke.mjs \
//     --root docs/verify-evidence-bundles \
//     --path zhiyu-mobile-recording-minutes-20261226/bundle.json
//
// Exit code 0 only when the projection is 200 and every customer artifact
// returns 200 with at least one byte.

import express from "express";
import path from "node:path";
import { pathToFileURL } from "node:url";

function parse(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--") && argv[i + 1] !== undefined) {
      out[argv[i].slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

const args = parse(process.argv.slice(2));
if (!args.root || !args.path) {
  console.error("usage: verify-evidence-bundle-smoke.mjs --root <evidence root> --path <rel bundle.json>");
  process.exit(2);
}

process.env.FACET_EVIDENCE_DIR = path.resolve(args.root);
const { registerTideOverviewRoutes } = await import(
  pathToFileURL(path.resolve(import.meta.dirname, "..", "facet", "tide-overview-routes.js")).href
);

const app = express();
app.use(express.json());
registerTideOverviewRoutes(app, { resolveUser: () => ({ email: "owner@local", via: "local" }) });
const srv = app.listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const base = `http://127.0.0.1:${srv.address().port}`;
let failures = 0;
try {
  const rel = args.path;
  console.log(`bundle route GET path=${rel} root=${process.env.FACET_EVIDENCE_DIR}`);
  const r = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(rel)}`);
  const body = await r.json();
  console.log(
    `status=${r.status} ok=${body.ok} bundleId=${body.bundle?.bundleId} verdict=${body.bundle?.verdict} ` +
      `scenarios=${body.bundle?.scenarios} artifacts=${body.bundle?.artifacts}`,
  );
  if (r.status !== 200 || body.ok !== true) {
    failures += 1;
    console.log(`error=${body.error?.reason} ${JSON.stringify(body.error?.details ?? [])}`);
  } else {
    const scenarios = body.customerView?.scenarios ?? [];
    console.log(`customerView scenarios=${scenarios.length} schema=${body.customerView?.schema}`);
    for (const s of scenarios) {
      for (const a of s.artifacts ?? []) {
        const ar = await fetch(`${base}${a.url}`);
        const buf = Buffer.from(await ar.arrayBuffer());
        const ok = ar.status === 200 && buf.length > 0;
        if (!ok) failures += 1;
        console.log(
          `artifact ${a.id}: status=${ar.status} content-type=${ar.headers.get("content-type")} bytes=${buf.length} ${ok ? "OK" : "FAIL"}`,
        );
      }
    }
  }
} finally {
  srv.close();
}
if (failures) process.exit(1);