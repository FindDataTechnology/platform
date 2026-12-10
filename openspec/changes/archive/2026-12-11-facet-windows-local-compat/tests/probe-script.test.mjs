// facet-windows-local-compat 3.1 — the probe script, checked structurally.
//
//   node --test openspec/changes/facet-windows-local-compat/tests/probe-script.test.mjs
//
// There is no Windows host in this environment, so this cannot execute the
// script. What it CAN pin is the two things a reviewer would otherwise have to
// take on faith: the file is syntactically well-formed (balanced delimiters,
// closed strings, a real param block), and it stays a READ-ONLY probe — every
// deletion it performs is on its own temp probe path.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, "..", "scripts", "probe-windows-local.ps1");
const src = fs.readFileSync(SCRIPT, "utf8").replace(/\r\n/g, "\n");

// A deliberately small PowerShell tokenizer: enough for the failures that
// actually break a .ps1. Not a parser — it says nothing about cmdlet semantics.
function scan(text) {
  const errors = [];
  const stack = [];
  const pairs = { ")": "(", "}": "{", "]": "[" };
  let i = 0;
  let line = 1;
  let lineComment = false;
  let blockDepth = 0;

  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "\n") {
      line += 1;
      lineComment = false;
      i += 1;
      continue;
    }
    if (lineComment) {
      i += 1;
      continue;
    }
    if (blockDepth > 0) {
      if (c === "#" && next === ">") {
        blockDepth -= 1;
        i += 2;
        continue;
      }
      if (c === "<" && next === "#") {
        blockDepth += 1;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (c === "<" && next === "#") {
      blockDepth += 1;
      i += 2;
      continue;
    }
    if (c === "#") {
      lineComment = true;
      i += 1;
      continue;
    }
    if (c === "'") {
      const start = line;
      i += 1;
      for (;;) {
        if (i >= text.length) {
          errors.push(`line ${start}: unterminated single-quoted string`);
          break;
        }
        if (text[i] === "\n") line += 1;
        if (text[i] === "'" && text[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (text[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (c === '"') {
      const start = line;
      i += 1;
      for (;;) {
        if (i >= text.length) {
          errors.push(`line ${start}: unterminated double-quoted string`);
          break;
        }
        if (text[i] === "`") {
          if (text[i + 1] === "\n") line += 1;
          i += 2;
          continue;
        }
        if (text[i] === '"' && text[i + 1] === '"') {
          i += 2;
          continue;
        }
        if (text[i] === "\n") line += 1;
        if (text[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (c === "(" || c === "{" || c === "[") {
      stack.push({ c, line });
      i += 1;
      continue;
    }
    if (c === ")" || c === "}" || c === "]") {
      const top = stack.pop();
      if (!top || top.c !== pairs[c]) {
        errors.push(`line ${line}: '${c}' closes '${top ? `${top.c}' opened at ${top.line}` : "nothing"}'`);
      }
      i += 1;
      continue;
    }
    i += 1;
  }
  if (blockDepth > 0) errors.push("unterminated <# block comment #>");
  for (const open of stack) errors.push(`line ${open.line}: unclosed '${open.c}'`);
  return errors;
}

test("the probe script parses: balanced delimiters, every string closed", () => {
  assert.deepEqual(scan(src), []);
});

test("it is a parameterised, Windows-PowerShell-5.1 script with a UTF-8 promise", () => {
  const head = src.split("\n").slice(0, 40).join("\n");
  assert.match(src, /^#requires -Version 5\.1/, "#requires must be the first line");
  assert.match(head, /\[CmdletBinding\(\)\]/);
  assert.match(head, /\[switch\]\$Json/);
  assert.match(head, /\[string\]\$OutFile/);
  assert.match(head, /\[switch\]\$SkipWriteProbes/, "a caller can demand a zero-touch run");
  assert.match(src, /UTF8Encoding/, "the report must not arrive as mojibake");
});

test("it probes every fact the spec names", () => {
  // OS version
  assert.match(src, /Win32_OperatingSystem/);
  // per-drive free space, and the 0-byte case that motivated the change
  assert.match(src, /Win32_LogicalDisk/);
  assert.match(src, /-Status "FAIL".*disk gate|disk gate/);
  // PATH: node / npm / git / facet / opencode
  for (const cmd of ["node", "npm", "git", "facet", "opencode"]) {
    assert.match(src, new RegExp(`Probe-Command -Command "${cmd}"|Get-Command "${cmd}"`), `probes ${cmd}`);
  }
  // the shim location Git Bash does not put on PATH
  assert.match(src, /%?APPDATA.*npm|Join-Path \$env:APPDATA "npm"/);
  // ConPTY by build number AND binary presence
  assert.match(src, /17763/);
  assert.match(src, /conhost\.exe/);
  // long paths: registry + a measured create
  assert.match(src, /LongPathsEnabled/);
  assert.match(src, /CreateDirectory/);
  assert.match(src, /LongPathChars/);
  // TEMP and the system drive root are actually written to (and cleaned up)
  assert.match(src, /Probe-Writable -Label "TEMP"/);
  assert.match(src, /system drive root/);
  // facet doctor output, captured line by line
  assert.match(src, /& \$facetBin doctor/);
});

test("it is read-only: every deletion is on the probe's own temp path", () => {
  assert.doesNotMatch(src, /Remove-Item/, "no cmdlet that could walk a user tree");
  assert.doesNotMatch(src, /\bdel\b|\brmdir\b|\brd\s/i, "no legacy delete aliases either");
  const deletes = [...src.matchAll(/::Delete\(([^)]*)/g)].map((m) => m[1]);
  assert.equal(deletes.length > 0, true, "it does clean up after itself");
  for (const args of deletes) {
    assert.match(args, /\$(extended|probe|probeRoot)\b/, `deletion targets a probe path, got: ${args}`);
  }
  // No repair path: the script advises, it never fixes.
  assert.doesNotMatch(src, /npm cache clean/i, "the probe only reports; cleaning stays a human decision");
});

test("the report survives a full disk: stdout first, file second", () => {
  assert.match(src, /Write-Output \$textReport/, "stdout is written before any file attempt");
  const writeAt = src.indexOf("WriteAllText($target");
  const stdoutAt = src.indexOf("Write-Output $textReport");
  assert.equal(stdoutAt > 0 && writeAt > stdoutAt, true, "a failed file write cannot swallow the report");
  assert.match(src, /report NOT written/, "and the failure is said out loud");
});

test("exit code is the verdict: FAIL fails, WARN does not", () => {
  assert.match(src, /if \(\$failCount -gt 0\) \{ exit 1 \}/);
  assert.match(src, /exit 0/);
});
