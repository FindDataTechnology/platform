#!/usr/bin/env node
// Guard: every error code the client branches on must survive publicErrorFor's
// SAFE_CODES allowlist, or the branch silently dies and falls back to invalid_request.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SOURCE_DIRS = ["web/src", "packages/core/src"];
const REDACTION_FILE = "lib/error-redaction.js";
const SAFE_RE = /const SAFE_CODES\s*=\s*new Set\(\[([\s\S]*?)\]\);/;
const CODE_CMP_RE = /((?:[\w$]+(?:\??\.))*)code\s*===?\s*["']([^"']+)["']/g;
const SOURCE_EXT = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"]);

function safeCodes(root) {
  const file = path.join(root, REDACTION_FILE);
  const match = fs.readFileSync(file, "utf8").match(SAFE_RE);
  if (!match) throw new Error(`${REDACTION_FILE}: SAFE_CODES block not found`);
  return new Set([...match[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]));
}

function sourceFiles(root) {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (SOURCE_EXT.has(path.extname(ent.name))) out.push(full);
    }
  };
  for (const dir of SOURCE_DIRS) walk(path.join(root, dir));
  return out;
}

function violations(root) {
  const safe = safeCodes(root);
  const found = new Map();
  for (const file of sourceFiles(root)) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      CODE_CMP_RE.lastIndex = 0;
      for (const m of line.matchAll(CODE_CMP_RE)) {
        const code = m[2];
        // `typeof x?.code === "string"` is a type guard, not an error-code branch.
        if (/\btypeof\b/.test(line) && ["string", "number", "object", "undefined"].includes(code)) continue;
        if (safe.has(code)) continue;
        if (!found.has(code)) found.set(code, []);
        found.get(code).push(`${path.relative(root, file)}:${i + 1}`);
      }
    });
  }
  return [...found.entries()]
    .map(([code, sites]) => ({ code, sites }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

function selfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "error-code-contract-"));
  try {
    for (const dir of ["lib", "web/src", "packages/core/src"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
    const redaction = path.join(root, REDACTION_FILE);
    const writeSafe = (codes) =>
      fs.writeFileSync(redaction, `const SAFE_CODES = new Set([${codes.map((c) => `"${c}"`).join(", ")}]);\n`);
    writeSafe(["safe_code"]);
    fs.writeFileSync(
      path.join(root, "web/src/fake.tsx"),
      'if (code === "safe_code") return 1;\nif (body?.code === "zzz-self-test-code") return 2;\nif (typeof e?.code === "string") return 3;\n',
    );
    const bad = violations(root);
    if (bad.length !== 1 || bad[0].code !== "zzz-self-test-code" || !bad[0].sites[0].includes("fake.tsx:2")) {
      throw new Error(`self-test failed: gate did not catch the planted code (${JSON.stringify(bad)})`);
    }
    writeSafe(["safe_code", "zzz-self-test-code"]);
    const good = violations(root);
    if (good.length !== 0) throw new Error(`self-test failed: gate still red after allowlisting (${JSON.stringify(good)})`);
    console.log("self-test: ok (caught planted code, cleared after allowlisting)");
    return 0;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const root = process.cwd();
if (process.argv.includes("--self-test")) process.exitCode = selfTest();
else {
  const bad = violations(root);
  const safe = safeCodes(root);
  const clientCodes = new Set();
  for (const file of sourceFiles(root)) {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      CODE_CMP_RE.lastIndex = 0;
      for (const m of line.matchAll(CODE_CMP_RE)) {
        if (/\btypeof\b/.test(line) && ["string", "number", "object", "undefined"].includes(m[2])) continue;
        clientCodes.add(m[2]);
      }
    }
  }
  console.log(`SAFE_CODES: ${safe.size}; client-consumed codes: ${clientCodes.size}; missing: ${bad.length}`);
  for (const { code, sites } of bad) {
    console.log(`  ${code} (${sites.length})`);
    for (const site of sites) console.log(`    ${site}`);
  }
  process.exitCode = bad.length ? 1 : 0;
}
