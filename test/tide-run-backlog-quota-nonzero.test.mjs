// Wiring guards for the Tide facet-chat runner's quota handling.
//
// 2027-01-01: two gaps found in scripts/tide-run-backlog.mjs:
//   (1) quota text arriving on a NON-ZERO exit (or an {ok:false} envelope)
//       was thrown as ENV_INFRA_ERROR right away — no same-session 「继续」 was
//       ever sent; the card just sat in ready.
//   (2) an env-level retry replayed argv built before any session anchor
//       existed, so the retry opened a SECOND facet-acp context session
//       (bl-mobile-control-plane-tier2: 21:27:07 mybllshm… → 21:29:04 myblobdj…).
//
//   node --test test/tide-run-backlog-quota-nonzero.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(path.join(ROOT, "scripts/tide-run-backlog.mjs"), "utf8");

test("non-zero exit with quota text is routed into the same-session 继续 loop (not thrown)", () => {
  const at = SRC.indexOf("if (quotaInDetail) {");
  assert.ok(at >= 0, "quotaInDetail branch exists");
  const branch = SRC.slice(at, at + 1500);
  const cut = branch.indexOf("break turnChecks;");
  assert.ok(cut > 0, "leaves the failure ladder before the env-kill throws");
  const before = branch.slice(0, cut);
  assert.match(before, /stopReason: "quota_exhausted"/, "synthesizes a quota_exhausted end_turn result");
  assert.doesNotMatch(before, /throw /, "no longer throws ENV_INFRA_ERROR on quota text");
});

test("turnChecks labels the whole non-zero-exit failure ladder", () => {
  assert.match(SRC, /turnChecks: \{\s*\n\s*if \(turn\.code !== 0\) \{/, "labelled block wraps the code!==0 ladder");
});

test("ok:false envelope with quota text enters the same-session 继续 loop", () => {
  assert.match(SRC, /if \(!j\.ok\) \{[\s\S]{0,600}?stopReason: "quota_exhausted"[\s\S]{0,200}?sessionId:/);
});

test("env-level retry rebuilds argv with --resume <anchor> when the original argv had none", () => {
  const m = /if \(envKill && envAttempt < ENV_KILL_ATTEMPTS\) \{([\s\S]{0,1500}?)continue;/.exec(SRC);
  assert.ok(m, "env-kill retry branch exists");
  assert.match(m[1], /readFacetSessionAnchor\(\{ work, startedAt: turnStartedAt \}\)/, "uses the fresh in-turn anchor");
  assert.match(m[1], /!args\.includes\("--resume"\)/, "only when the argv did not carry one");
  assert.match(m[1], /command = again\.command;[\s\S]{0,80}?args = again\.args;/, "rebuilds argv via facetChatArgs");
  assert.match(SRC, /let \{ command, args \} = facetChatArgs\(/, "argv is reassignable");
});

test("quota-continue sid fallback also respects the turn's freshness gate", () => {
  assert.match(SRC, /const quotaSid = j\.sessionId[\s\S]{0,200}?readFacetSessionAnchor\(\{ work, startedAt: turnStartedAt \}\);/);
});
