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
