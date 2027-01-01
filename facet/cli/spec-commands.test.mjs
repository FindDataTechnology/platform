import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { specMain, SPEC_USAGE } from "./spec-commands.mjs";

async function run(argv) {
  const out = [];
  const errs = [];
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;
  process.stdout.write = (chunk) => {
    out.push(String(chunk));
    return true;
  };
  process.stderr.write = (chunk) => {
    errs.push(String(chunk));
    return true;
  };
  try {
    const code = await specMain(argv);
    const stdout = out.join("");
    const stderr = errs.join("");
    let json = null;
    let errJson = null;
    try {
      json = stdout.trim() ? JSON.parse(stdout.trim().split("\n").at(-1)) : null;
    } catch {
      json = null;
    }
    try {
      errJson = stderr.trim() ? JSON.parse(stderr.trim().split("\n").at(-1)) : null;
    } catch {
      errJson = null;
    }
    return { code, stdout, stderr, json, errJson };
  } finally {
    process.stdout.write = stdoutWrite;
    process.stderr.write = stderrWrite;
  }
}

test("spec CLI: usage, help and argument parser failures use documented exit codes", async () => {
  const noArgs = await run([]);
  assert.equal(noArgs.code, 2);
  assert.match(noArgs.stdout, /usage: facet spec/);

  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /usage: facet spec/);
  assert.ok(help.stdout.includes(SPEC_USAGE.split("\n")[0]));

  const missingValue = await run(["--tenant"]);
  assert.equal(missingValue.code, 2);
  assert.equal(missingValue.errJson.ok, false);
  assert.equal(missingValue.errJson.error.code, "USAGE");
  assert.match(missingValue.errJson.error.message, /--tenant 需要一个值/);

  const unknownGroup = await run(["nope", "sub"]);
  assert.equal(unknownGroup.code, 2);
  assert.equal(unknownGroup.errJson.ok, false);
  assert.equal(unknownGroup.errJson.error.code, "USAGE");
  assert.match(unknownGroup.errJson.error.message, /未知 spec 子命令组：nope/);
});

test("spec CLI: offline contract static audit produces stable summary", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-contract-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  spawnSync("git", ["init", "-q", dir], { encoding: "utf8" });
  const result = await run(["contract", "--static", "--root", dir]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.json.ok, true);
  assert.equal(result.json.schema, "harness-layer-cli/1");
  assert.equal(result.json.contract.schema, "harness-contract-audit/1");
  assert.equal(result.json.ledger.checked, false);
  assert.equal(result.json.ledger.note, "static");
  assert.equal(result.json.contract.summary.stories, 0);
  assert.equal(typeof result.json.board, "object");
});

test("spec CLI: offline USAGE/validation failures happen before any PG connection", async () => {
  const noLineageArgs = await run(["memory", "lineage-diff"]);
  assert.equal(noLineageArgs.code, 2);
  assert.equal(noLineageArgs.errJson.error.code, "USAGE");
  assert.match(noLineageArgs.errJson.error.message, /--before <file> 与 --after <file>/);

  const ackMissingId = await run(["interaction", "ack"]);
  assert.equal(ackMissingId.code, 2);
  assert.equal(ackMissingId.errJson.error.code, "USAGE");

  const assembleMissingFile = await run(["runtime", "assemble"]);
  assert.equal(assembleMissingFile.code, 2);
  assert.equal(assembleMissingFile.errJson.error.code, "USAGE");

  const showMissingId = await run(["runtime", "show"]);
  assert.equal(showMissingId.code, 2);
  assert.equal(showMissingId.errJson.error.code, "USAGE");

  const reviewBatch = await run(["memory", "review-batch", "--apply"]);
  assert.notEqual(reviewBatch.code, 0);
  assert.equal(reviewBatch.errJson.ok, false);
});

test("spec CLI: malformed JSON input files are rejected before store access", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const badJson = path.join(dir, "bad.json");
  fs.writeFileSync(badJson, "{broken", "utf8");

  const interaction = await run(["interaction", "post", "--file", badJson]);
  assert.equal(interaction.code, 2);
  assert.equal(interaction.errJson.error.code, "USAGE");
  assert.match(interaction.errJson.error.message, /读取 JSON 文件失败/);

  const runtime = await run(["runtime", "assemble", "--file", badJson]);
  assert.equal(runtime.code, 2);
  assert.equal(runtime.errJson.error.code, "USAGE");

  const arrayInput = path.join(dir, "array.json");
  fs.writeFileSync(arrayInput, "[]", "utf8");
  const notObject = await run(["runtime", "assemble", "--file", arrayInput]);
  assert.equal(notObject.code, 2);
  assert.equal(notObject.errJson.error.code, "USAGE");
  assert.match(notObject.errJson.error.message, /must be a JSON object/);
});