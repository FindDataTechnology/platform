#!/usr/bin/env node
// test-dynamic-key-gate: unit tests for the dynamic key gate regexes in check-locales.js.
//
// Tests the three detection patterns directly:
//   1. Template literal t(`prefix.${var}`) — TEMPLATE_T_RE
//   2. Ternary t(cond ? "a" : "b") — TERNARY_T_RE
//   3. Pure variable t(key) — PURE_VAR_T_RE
//
// Run: node scripts/test-dynamic-key-gate.mjs

// Duplicated from check-locales.js — keep in sync
const TEMPLATE_T_RE = /\bt\(\s*`([^`$]*(?:\$\{[^}]*\}[^`$]*)*)`/g;
const TERNARY_T_RE = /\bt\([^)]*?\?\s*["'`]([A-Za-z0-9_$][A-Za-z0-9_$.\-]*)["'`]\s*:\s*["'`]([A-Za-z0-9_$][A-Za-z0-9_$.\-]*)["'`]/g;
const PURE_VAR_T_RE = /(?<![a-zA-Z0-9_$])t\(\s*([A-Za-z_$][A-Za-z0-9_$.]*)\s*[,)]/g;

function extractStaticPrefix(template) {
  const dollar = template.indexOf("${");
  return dollar === -1 ? template : template.slice(0, dollar);
}

let pass = 0;
let fail = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  PASS: ${name}`);
    pass++;
  } catch (e) {
    console.error(`  FAIL: ${name}: ${e.message}`);
    fail++;
  }
}

console.log("Dynamic key gate regex tests:");

// ── Template literal detection ──────────────────────────────────────────

// biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture must keep the template literal verbatim
test("TEMPLATE_T_RE matches t(`prefix.${var}`)", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture must keep the template literal verbatim
  const text = 'const x = t(`tasks.status.${badge}`);';
  const m = [...text.matchAll(TEMPLATE_T_RE)];
  if (m.length !== 1) throw new Error(`Expected 1 match, got ${m.length}`);
  // Regex captures full template content; extractStaticPrefix strips the ${...}
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the expected value is a captured template literal
  if (m[0][1] !== "tasks.status.${badge}") throw new Error('Expected "tasks.status.${badge}", got "' + m[0][1] + '"');
  if (extractStaticPrefix(m[0][1]) !== "tasks.status.") throw new Error(`extractStaticPrefix should return "tasks.status."`);
});

// biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture must keep the template literal verbatim
test("TEMPLATE_T_RE matches t(`simple.${x}.more`)", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture must keep the template literal verbatim
  const text = 't(`a.${b}.c`)';
  const m = [...text.matchAll(TEMPLATE_T_RE)];
  if (m.length !== 1) throw new Error(`Expected 1 match, got ${m.length}`);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the expected value is a captured template literal
  if (m[0][1] !== "a.${b}.c") throw new Error('Expected "a.${b}.c", got "' + m[0][1] + '"');
  if (extractStaticPrefix(m[0][1]) !== "a.") throw new Error(`extractStaticPrefix should return "a."`);
});

test("TEMPLATE_T_RE does not match t(\"literal.key\")", () => {
  const text = 't("literal.key")';
  const m = [...text.matchAll(TEMPLATE_T_RE)];
  if (m.length !== 0) throw new Error(`Expected 0 matches, got ${m.length}`);
});

test("TEMPLATE_T_RE does not match fetch(`/api/...`)", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture must keep the template literal verbatim
  const text = 'fetch(`/api/zhiyu/rooms/${id}/end`)';
  const m = [...text.matchAll(TEMPLATE_T_RE)];
  if (m.length !== 0) throw new Error(`Expected 0 matches (not a t() call), got ${m.length}`);
});

test("extractStaticPrefix returns full string when no ${", () => {
  if (extractStaticPrefix("simple.key") !== "simple.key") throw new Error("Expected 'simple.key'");
});

test("extractStaticPrefix returns text before ${", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture must keep the template literal verbatim
  if (extractStaticPrefix("prefix.${var}") !== "prefix.") throw new Error("Expected 'prefix.'");
});

// ── Ternary detection ───────────────────────────────────────────────────

test("TERNARY_T_RE matches t(cond ? \"a.b\" : \"c.d\")", () => {
  const text = 't(cond ? "a.b" : "c.d")';
  const m = [...text.matchAll(TERNARY_T_RE)];
  if (m.length !== 1) throw new Error(`Expected 1 match, got ${m.length}`);
  if (m[0][1] !== "a.b" || m[0][2] !== "c.d") throw new Error(`Expected a.b/c.d, got ${m[0][1]}/${m[0][2]}`);
});

test("TERNARY_T_RE matches t(x ? `a.b` : `c.d`)", () => {
  const text = "t(x ? `a.b` : `c.d`)";
  const m = [...text.matchAll(TERNARY_T_RE)];
  if (m.length !== 1) throw new Error(`Expected 1 match, got ${m.length}`);
});

test("TERNARY_T_RE does not match t(\"literal\")", () => {
  const text = 't("literal")';
  const m = [...text.matchAll(TERNARY_T_RE)];
  if (m.length !== 0) throw new Error(`Expected 0 matches, got ${m.length}`);
});

test("TERNARY_T_RE captures both literal branches", () => {
  const text = 't(job.paused ? "tasks.status.paused" : "tasks.status.running")';
  const m = [...text.matchAll(TERNARY_T_RE)];
  if (m.length !== 1) throw new Error(`Expected 1 match, got ${m.length}`);
  if (m[0][1] !== "tasks.status.paused" || m[0][2] !== "tasks.status.running") {
    throw new Error(`Expected tasks.status.paused/running, got ${m[0][1]}/${m[0][2]}`);
  }
});

// ── Pure variable detection ─────────────────────────────────────────────

test("PURE_VAR_T_RE matches t(keyFromServer)", () => {
  const text = 'const x = t(keyFromServer);';
  const m = [...text.matchAll(PURE_VAR_T_RE)];
  if (m.length !== 1) throw new Error(`Expected 1 match, got ${m.length}`);
  if (m[0][1] !== "keyFromServer") throw new Error(`Expected "keyFromServer", got "${m[0][1]}"`);
});

test("PURE_VAR_T_RE matches t(obj.key)", () => {
  const text = 't(obj.key)';
  const m = [...text.matchAll(PURE_VAR_T_RE)];
  if (m.length !== 1) throw new Error(`Expected 1 match, got ${m.length}`);
  if (m[0][1] !== "obj.key") throw new Error(`Expected "obj.key", got "${m[0][1]}"`);
});

test("PURE_VAR_T_RE does not match t(\"literal\")", () => {
  const text = 't("literal.key")';
  const m = [...text.matchAll(PURE_VAR_T_RE)];
  if (m.length !== 0) throw new Error(`Expected 0 matches, got ${m.length}`);
});

// biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture must keep the template literal verbatim
test("PURE_VAR_T_RE does not match t(`template.${var}`)", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture must keep the template literal verbatim
  const text = 't(`template.${var}`)';
  const m = [...text.matchAll(PURE_VAR_T_RE)];
  if (m.length !== 0) throw new Error(`Expected 0 matches, got ${m.length}`);
});

test("PURE_VAR_T_RE regex-level matches this.x (gate code skips it)", () => {
  const text = 't(this.x)';
  const m = [...text.matchAll(PURE_VAR_T_RE)];
  if (m.length !== 1) throw new Error(`Expected 1 regex match, got ${m.length}`);
  // The gate code has: if (key.startsWith("this.")) continue;
  if (!m[0][1].startsWith("this.")) throw new Error("Expected this.x to match regex");
});

test("PURE_VAR_T_RE does not match setTimeout(", () => {
  const text = 'setTimeout(fn, 100)';
  const m = [...text.matchAll(PURE_VAR_T_RE)];
  if (m.length !== 0) throw new Error(`Expected 0 matches (not t()), got ${m.length}`);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);