#!/usr/bin/env node
// ── verify-evidence-bundle CLI ──────────────────────────────────────────────
//
//   node scripts/verify-evidence-bundle.mjs build --spec <spec.json> --out <dir>
//   node scripts/verify-evidence-bundle.mjs validate <bundle.json> [--root <dir>]
//   node scripts/verify-evidence-bundle.mjs customer <bundle.json>
//        [--out-json <file>] [--out-html <file>]
//
// build     copy artifacts listed in the spec into the bundle dir, hash them,
//           write bundle.json + summary.md (+ customer-view.json/.html).
// validate  structural validation + on-disk sha256/bytes integrity.
// customer  re-project a validated bundle to its customer-safe view; refuses
//           an unsafe projection (emails/tokens) instead of publishing it.
//
// Exit codes: 0 ok; 1 validation/integrity/safety failure or usage error.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import {
  buildBundleFromSpec,
  buildCustomerView,
  renderCustomerViewHtml,
  validateCustomerView,
  validateVerifyEvidenceBundle,
  verifyBundleIntegrity,
} from "../lib/verify-evidence-bundle.js";

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        out[key] = next;
        i += 1;
      } else {
        out[key] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exitCode = 1;
}

function loadAndCheck(bundlePath, rootDir = null) {
  if (!bundlePath || !existsSync(bundlePath)) {
    return { ok: false, errors: [`bundle file not found: ${bundlePath ?? "(missing)"}`] };
  }
  let bundle;
  try {
    bundle = JSON.parse(readFileSync(bundlePath, "utf8"));
  } catch (err) {
    return { ok: false, errors: [`bundle is not valid JSON: ${err?.message ?? err}`] };
  }
  const structural = validateVerifyEvidenceBundle(bundle);
  if (!structural.ok) return { ok: false, bundle, errors: structural.errors };
  const root = rootDir || path.dirname(path.resolve(bundlePath));
  const integrity = verifyBundleIntegrity({ bundle, rootDir: root });
  return { ok: integrity.ok, bundle, errors: integrity.errors, integrity };
}

function cmdBuild(args) {
  const spec = args.spec;
  const out = args.out;
  if (typeof spec !== "string" || typeof out !== "string") {
    return fail("usage: verify-evidence-bundle build --spec <spec.json> --out <dir>");
  }
  try {
    const result = buildBundleFromSpec({ specPath: spec, outDir: out });
    console.log(
      JSON.stringify(
        {
          ok: true,
          outDir: result.outDir,
          bundleId: result.bundle.bundleId,
          verdict: result.bundle.verdict,
          scenarios: result.bundle.scenarios.length,
          customerView: Boolean(result.customerView),
          files: result.files,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    fail(String(err?.message ?? err));
  }
}

function cmdValidate(args) {
  const bundlePath = args._[0];
  if (!bundlePath) return fail("usage: verify-evidence-bundle validate <bundle.json> [--root <dir>]");
  const checked = loadAndCheck(bundlePath, typeof args.root === "string" ? args.root : null);
  if (!checked.ok) {
    console.error(`INVALID ${bundlePath}`);
    for (const e of checked.errors) console.error(`- ${e}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `OK ${checked.bundle.schema} ${checked.bundle.bundleId} verdict=${checked.bundle.verdict} ` +
      `scenarios=${checked.bundle.scenarios.length} artifacts_checked=${checked.integrity?.checked ?? 0}`,
  );
}

function cmdCustomer(args) {
  const bundlePath = args._[0];
  if (!bundlePath) return fail("usage: verify-evidence-bundle customer <bundle.json> [--out-json <file>] [--out-html <file>]");
  const checked = loadAndCheck(bundlePath);
  if (!checked.ok) {
    console.error(`INVALID ${bundlePath}`);
    for (const e of checked.errors) console.error(`- ${e}`);
    process.exitCode = 1;
    return;
  }
  if (checked.bundle.customerView?.visible !== true) {
    return fail("bundle has no visible customerView (customerView.visible != true)");
  }
  const view = buildCustomerView(checked.bundle, { artifactUrl: (p) => p });
  const validation = validateCustomerView(view);
  if (!validation.ok) {
    console.error("UNSAFE customer view:");
    for (const e of validation.errors) console.error(`- ${e}`);
    process.exitCode = 1;
    return;
  }
  const baseDir = path.dirname(path.resolve(bundlePath));
  const outJson = typeof args["out-json"] === "string" ? args["out-json"] : path.join(baseDir, "customer-view.json");
  const outHtml = typeof args["out-html"] === "string" ? args["out-html"] : path.join(baseDir, "customer-view.html");
  writeFileSync(outJson, `${JSON.stringify(view, null, 2)}\n`);
  writeFileSync(outHtml, renderCustomerViewHtml(view));
  console.log(JSON.stringify({ ok: true, bundleId: view.bundleId, outJson, outHtml, scenarios: view.scenarios.length }, null, 2));
}

export function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  const args = parseArgs(rest);
  if (cmd === "build") return cmdBuild(args);
  if (cmd === "validate") return cmdValidate(args);
  if (cmd === "customer") return cmdCustomer(args);
  fail("usage: verify-evidence-bundle <build|validate|customer> ...");
}

if (isScriptEntry("verify-evidence-bundle.mjs", import.meta.url)) {
  main();
}