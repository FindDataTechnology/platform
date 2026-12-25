// edge-entry-probe 单测（edge-entry-multi-live 1.1.4）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { classifyHttpCode, evaluateEntry, parseDnsAddresses, probeDomain } from "./edge-entry-probe.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = path.join(REPO_ROOT, "scripts", "edge-entry-probe.mjs");

test("parseDnsAddresses keeps only IPv4 lines", () => {
  assert.deepEqual(parseDnsAddresses("103.236.89.212\n103.236.94.58\n\n"), ["103.236.89.212", "103.236.94.58"]);
});

test("parseDnsAddresses ignores CNAME/garbage and empty input", () => {
  assert.deepEqual(parseDnsAddresses("craw.example.com.\nnot-ip\n"), []);
  assert.deepEqual(parseDnsAddresses(""), []);
});

test("classifyHttpCode maps 200 to ok", () => {
  assert.equal(classifyHttpCode("200"), "ok");
});

test("classifyHttpCode maps 000 to entry-unreachable", () => {
  assert.equal(classifyHttpCode("000"), "entry-unreachable");
});

test("classifyHttpCode maps 502/503/504 to backend", () => {
  assert.equal(classifyHttpCode("502"), "backend");
  assert.equal(classifyHttpCode("503"), "backend");
  assert.equal(classifyHttpCode("504"), "backend");
});

test("classifyHttpCode maps 404 to other", () => {
  assert.equal(classifyHttpCode("404"), "other");
});

test("single A record is red even when it answers 200", () => {
  const r = evaluateEntry({
    domain: "craw.finddatatech.cloud",
    addresses: ["103.236.89.212"],
    responses: { "103.236.89.212": "200" },
  });
  assert.equal(r.ok, false);
  assert.equal(r.problems[0].kind, "single-entry");
  assert.match(r.lines[0], /入口单点/);
});

test("two A records both 200 is green", () => {
  const r = evaluateEntry({
    domain: "craw.finddatatech.cloud",
    addresses: ["103.236.89.212", "103.236.94.58"],
    responses: { "103.236.89.212": "200", "103.236.94.58": "200" },
  });
  assert.equal(r.ok, true);
  assert.equal(r.problems.length, 0);
});

test("two A records where one is 000 is red entry-unreachable", () => {
  const r = evaluateEntry({
    domain: "craw.finddatatech.cloud",
    addresses: ["103.236.89.212", "103.236.94.58"],
    responses: { "103.236.89.212": "200", "103.236.94.58": "000" },
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.kind === "entry-unreachable" && p.ip === "103.236.94.58"));
});

test("two A records where one is 502 is red backend", () => {
  const r = evaluateEntry({
    domain: "craw.finddatatech.cloud",
    addresses: ["103.236.89.212", "103.236.94.58"],
    responses: { "103.236.89.212": "200", "103.236.94.58": "502" },
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.kind === "backend" && p.ip === "103.236.94.58"));
});

test("probeDomain uses injected dns/curl and dedups addresses", () => {
  const seen = [];
  const r = probeDomain("craw.finddatatech.cloud", {
    runDns: () => "103.236.89.212\n103.236.94.58\n103.236.94.58\n",
    runCurl: (_d, ip) => {
      seen.push(ip);
      return "200";
    },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(seen, ["103.236.89.212", "103.236.94.58"]);
});

test("CLI usage error exits 2 (distinct from red exit 1)", () => {
  const r = spawnSync(process.execPath, [PROBE], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage:/);
});