import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("pack-distributions page lists ledger records, shows snapshot detail and honest revoke notice", () => {
  const html = fs.readFileSync(new URL("./web/public/pack-distributions.html", import.meta.url), "utf8");
  assert.match(html, /<title>分发台账 · Facet<\/title>/);
  assert.match(html, /pack-distribution-api\/1/);
  assert.match(html, /id="list"/);
  assert.match(html, /id="detail"/);
  assert.match(html, /id="stats"/);
  assert.match(html, /id="revokeReason"/);
  assert.match(html, /\/api\/pack-distribute\/releases/);
  assert.match(html, /\/revoke`/);
  assert.match(html, /platformRevoked=false/);
  assert.match(html, /releases revoke \$\{esc\(r\.id\)\} --platform/);
  assert.match(html, /\/auth\/login\?next=\/pack-distributions/);
  assert.match(html, /function esc\(/);
  assert.doesNotMatch(html, /<script[^>]+src=/);
});

test("pack-distributions route and artifacts-page navigation are wired", () => {
  const index = fs.readFileSync(new URL("./index.js", import.meta.url), "utf8");
  assert.match(index, /"\/pack-distributions"/);
  assert.match(index, /web", "public", "pack-distributions\.html"/);
  const artifacts = fs.readFileSync(new URL("./web/public/artifacts.html", import.meta.url), "utf8");
  assert.match(artifacts, /href="\/pack-distributions"/);
});
