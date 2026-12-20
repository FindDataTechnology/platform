// The redaction pass must pass through every code the client branches on.
//
// 2026-12-11 audit: 29 client-consumed codes were absent from SAFE_CODES and
// publicCode flattened them to internal_error — the client's `body.code ===
// "billing-account-required"` branch could never fire. This test pins the
// contract from the server side (the audit script pins it from the client side).
import test from "node:test";
import assert from "node:assert/strict";
import { publicError } from "./error-redaction.js";

test("client-consumed domain codes survive redaction", () => {
  for (const code of [
    "billing-account-required",
    "capacity_exceeded",
    "params-invalid",
    "permission_denied",
    "run_domain_unreachable",
    "EDGE_KIND_RUN_DOMAIN",
    "INSTALL_IS_A_BASE_SURFACE",
    "official_en_coverage_incomplete",
  ]) {
    assert.equal(publicError({ code }).code, code, `${code} must pass through`);
  }
});

test("unknown codes still flatten", () => {
  assert.equal(publicError({ code: "totally_new_unregistered" }).code, "internal_error");
});

test("allowlist hygiene: disjoint from SAFE_CODES and never client-facing", async () => {
  const { readFileSync } = await import("node:fs");
  const { readdirSync } = await import("node:fs");
  const path = await import("node:path");
  const root = path.resolve(import.meta.dirname, "..");
  const allow = JSON.parse(readFileSync(path.join(root, "scripts/error-code-allowlist.json"), "utf8"));
  const safeSrc = readFileSync(path.join(root, "lib/error-redaction.js"), "utf8");
  const safeBlock = /const SAFE_CODES\s*=\s*new Set\(\[([\s\S]*?)\]\)/.exec(safeSrc)?.[1] ?? "";
  // ① disjoint: a code that IS client-facing belongs in SAFE_CODES; being on
  // both lists would mean the allowlist is silently widening the contract.
  for (const { code } of allow) {
    assert.ok(!new RegExp(`"${code}"`).test(safeBlock), `${code} is on BOTH the allowlist and SAFE_CODES`);
  }
  // ② never client-facing: no allowlisted code may appear in either frontend
  // tree — if it does, the client branches on a code the server never emits.
  const walk = (rel) => {
    const abs = path.join(root, rel);
    let out = [];
    try {
      for (const e of readdirSync(abs, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name.startsWith("dist")) continue;
        const next = `${rel}/${e.name}`;
        out = e.isDirectory() ? out.concat(walk(next)) : /\.[cm]?[jt]sx?$/.test(e.name) ? out.concat(next) : out;
      }
    } catch { /* absent tree (snapshot) */ }
    return out;
  };
  const frontFiles = [...walk("web/src"), ...walk("facet/web/src")];
  for (const { code } of allow) {
    for (const f of frontFiles) {
      const txt = readFileSync(path.join(root, f), "utf8");
      assert.ok(!txt.includes(`"${code}"`) && !txt.includes(`'${code}'`), `${code} appears in ${f} but is allowlisted as never-client-facing`);
    }
  }
});
