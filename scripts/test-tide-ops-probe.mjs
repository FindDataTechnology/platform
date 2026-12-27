#!/usr/bin/env node
// Tests for ops-external-probe-operator-cards (1.1/1.2/1.3):
// pure verdict/state machine + CLI skeleton/dedup/recovery + launchd script.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { classifyProbeRound, nextProbeState } from "../lib/ops-probe.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CLI = path.join(HERE, "tide-ops-probe.mjs");

const nodes = (cheap6Ok, extraOk = true) => [
  { name: "cheap-6", host: "cheap-6", port: 6443, ok: cheap6Ok },
  { name: "cheap-7", host: "cheap-7", port: 6443, ok: extraOk },
];
const endpoints = (failing = 0, status = 502) =>
  Array.from({ length: 16 }, (_, i) => ({
    url: `d${String(i).padStart(2, "0")}.finddatatech.cloud`,
    status: i < failing ? status : 200,
  }));

test("control plane unreachable 2 consecutive rounds → incident true and names cheap-6:6443", () => {
  const r1 = classifyProbeRound({ nodes: nodes(false), endpoints: endpoints(0) });
  assert.equal(r1.incident, false, "single round must not alert");
  const r2 = classifyProbeRound({ nodes: nodes(false), endpoints: endpoints(0), prev: r1 });
  assert.equal(r2.incident, true);
  assert.ok(r2.reasons.some((x) => x.includes("cheap-6:6443 不可达 ×2 轮")), JSON.stringify(r2.reasons));
});

test("≥3 public endpoints 5xx for 2 consecutive rounds → incident; 4xx and single round are not", () => {
  const oneRound = classifyProbeRound({ nodes: nodes(true), endpoints: endpoints(5) });
  assert.equal(oneRound.incident, false);
  const second = classifyProbeRound({ nodes: nodes(true), endpoints: endpoints(5), prev: oneRound });
  assert.equal(second.incident, true);
  assert.ok(second.reasons.some((x) => x.includes("5xx 域数=5")), JSON.stringify(second.reasons));
  const two = endpoints(2);
  const a = classifyProbeRound({ nodes: nodes(true), endpoints: two });
  const b = classifyProbeRound({ nodes: nodes(true), endpoints: two, prev: a });
  assert.equal(b.incident, false, "fewer than 3 failing endpoints must not alert");
  const fourxx = endpoints(16, 404);
  const c = classifyProbeRound({ nodes: nodes(true), endpoints: fourxx });
  const d = classifyProbeRound({ nodes: nodes(true), endpoints: fourxx, prev: c });
  assert.equal(d.incident, false, "4xx is a live edge, not a fault");
});

test("all green 2 rounds → incident false", () => {
  const a = classifyProbeRound({ nodes: nodes(true), endpoints: endpoints(0) });
  const b = classifyProbeRound({ nodes: nodes(true), endpoints: endpoints(0), prev: a });
  assert.equal(a.incident, false);
  assert.equal(b.incident, false);
  assert.deepEqual(b.reasons, []);
});

test("2026-12-19 accident replay: 6443 timeout + 9×502 + 5×503 → names 14 domains", () => {
  const eps = [
    ...Array.from({ length: 9 }, (_, i) => ({ url: `e5-${i}.finddatatech.cloud`, status: 502 })),
    ...Array.from({ length: 5 }, (_, i) => ({ url: `e3-${i}.finddatatech.cloud`, status: 503 })),
  ];
  const prev = { nodes: nodes(false), endpoints: eps };
  const verdict = classifyProbeRound({ nodes: nodes(false), endpoints: eps, prev });
  assert.equal(verdict.incident, true);
  assert.ok(verdict.reasons.some((r) => r.includes("cheap-6:6443 不可达")), JSON.stringify(verdict.reasons));
  assert.ok(verdict.reasons.some((r) => r.includes("5xx 域数=14")), JSON.stringify(verdict.reasons));
});

test("state machine: open once per key, continues without duplicate, recovers after 2 clean rounds", () => {
  const round = { nodes: nodes(false), endpoints: endpoints(0) };
  const v1 = classifyProbeRound({ ...round });
  const v2 = classifyProbeRound({ ...round, prev: v1 });
  assert.equal(v2.incident, true);
  const s0 = nextProbeState(null, { ...v2, now: 1000 });
  assert.equal(s0.phase, "open");
  assert.equal(s0.openedThisRound, true);
  assert.equal(s0.key, v2.key);
  assert.equal(s0.consecutiveRounds, 1);
  const s1 = nextProbeState(s0, { ...v2, key: v2.key, incident: true, reasons: v2.reasons, now: 2000 });
  assert.equal(s1.phase, "open");
  assert.equal(s1.openedThisRound, false, "same key must not open a second card");
  assert.equal(s1.consecutiveRounds, 2);
  assert.equal(s1.openedAt, 1000);
  const clean = classifyProbeRound({ nodes: nodes(true), endpoints: endpoints(0), prev: s1 });
  assert.equal(clean.incident, false);
  const s2 = nextProbeState(s1, { ...clean, now: 3000 });
  assert.equal(s2.phase, "open", "one healthy round is not enough");
  assert.equal(s2.recoveredThisRound, false);
  const s3 = nextProbeState(s2, { ...clean, now: 4000 });
  assert.equal(s3.phase, "recovered");
  assert.equal(s3.recoveredThisRound, true);
  assert.equal(s3.recoveredAt, 4000);
});

test("targets file shape: dialable critical nodes + live public endpoints", () => {
  const t = JSON.parse(readFileSync(path.join(ROOT, "lib", "ops-probe-targets.json"), "utf8"));
  assert.ok(Array.isArray(t.criticalNodes) && t.criticalNodes.length >= 1);
  // ops-incident-20261227-2305: host was the k8s node name "cheap-6", which has no
  // mesh DNS record (ENOTFOUND → 564 false "unreachable" rounds). Targets must use
  // the resolvable mesh FQDN while keeping the node name for card slugs.
  assert.ok(t.criticalNodes.some((n) => n.name === "cheap-6" && n.host === "cheap6.mesh.finddata.cn" && n.port === 6443));
  assert.ok(t.criticalNodes.some((n) => n.name === "cheap-6-etcd" && n.host === "cheap6.mesh.finddata.cn" && n.port === 2379));
  // Dial host must be an IP literal or FQDN — never an unresolvable bare short name.
  assert.ok(
    t.criticalNodes.every((n) => typeof n.host === "string" && (/^(\d{1,3}\.){3}\d{1,3}$/.test(n.host) || n.host.includes("."))),
    JSON.stringify(t.criticalNodes),
  );
  // ops-incident-20261228-0018: api./serving. are NXDOMAIN (status 0 every round) and
  // were not registered at the edge; together with one real 502 they hit "5xx 域数=3".
  assert.ok(Array.isArray(t.publicEndpoints) && t.publicEndpoints.length === 14);
  assert.equal(new Set(t.publicEndpoints).size, t.publicEndpoints.length);
  assert.ok(t.publicEndpoints.every((d) => typeof d === "string" && d.includes(".")));
  assert.ok(!t.publicEndpoints.includes("api.finddatatech.cloud"));
  assert.ok(!t.publicEndpoints.includes("serving.finddatatech.cloud"));
});

test("classifyProbeRound keeps the readable target label when dial host is an IP/FQDN", () => {
  const fqdnNodes = (ok) => [
    { target: "cheap-6:6443", host: "cheap6.mesh.finddata.cn", port: 6443, ok },
  ];
  const r1 = classifyProbeRound({ nodes: fqdnNodes(false), endpoints: endpoints(0) });
  const r2 = classifyProbeRound({ nodes: fqdnNodes(false), endpoints: endpoints(0), prev: r1 });
  assert.equal(r2.incident, true);
  assert.ok(r2.reasons.some((x) => x.includes("cheap-6:6443 不可达 ×2 轮")), JSON.stringify(r2.reasons));
});

function tmpWork() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ops-probe-test-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
function runCli(args) {
  const out = execFileSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return JSON.parse(out);
}
function writeFixture(dir, name, obj) {
  const p = path.join(dir, name);
  writeFileSync(p, JSON.stringify(obj));
  return p;
}
const incidentRound = { nodes: nodes(false), endpoints: endpoints(0), now: "2026-12-20T07:30:00Z" };
const greenRound = { nodes: nodes(true), endpoints: endpoints(0), now: "2026-12-20T08:00:00Z" };
const prevIncident = { nodes: nodes(false), endpoints: endpoints(0) };

test("CLI: incident materialises an operate card skeleton with probe evidence", () => {
  const { dir, cleanup } = tmpWork();
  try {
    const fx = writeFixture(dir, "incident.json", { ...incidentRound, prev: prevIncident });
    const changes = path.join(dir, "changes");
    const state = path.join(dir, "state.json");
    const out = runCli(["--fixture", fx, "--state", state, "--changes-dir", changes]);
    assert.equal(out.outcomes[0].action, "open");
    const dirs = readdirSync(changes).filter((n) => n.startsWith("ops-incident-"));
    assert.equal(dirs.length, 1);
    const cdir = path.join(changes, dirs[0]);
    for (const rel of ["proposal.md", "tasks.yaml", "tasks.md"]) assert.ok(existsSync(path.join(cdir, rel)), `missing ${rel}`);
    const notes = readdirSync(path.join(cdir, "notes"));
    assert.ok(notes.some((n) => /^probe-.*\.md$/.test(n)));
    const tasks = readFileSync(path.join(cdir, "tasks.yaml"), "utf8");
    assert.match(tasks, /kind:\s*operate/);
    assert.match(tasks, /role:\s*tide-operator/);
    assert.match(tasks, /notes\/op-/);
    // file-contains resolves its target against the WORKSPACE root, not the
    // change directory — a bare `notes/op-*.md` reads as missing (unknown)
    // forever. The card must name the workspace-root-relative repo path.
    assert.match(tasks, new RegExp(`target:\\s*openspec/changes/${dirs[0]}/notes/op-\\d{8}-\\d{4}\\.md`));
    const probeNote = readFileSync(path.join(cdir, "notes", notes.find((n) => n.startsWith("probe-"))), "utf8");
    assert.match(probeNote, /cheap-6:6443 不可达/);
    assert.match(probeNote, /判据命令/);
  } finally { cleanup(); }
});

test("CLI: same fault 3 more rounds → still one card; recovery appends recovered note and keeps dir", () => {
  const { dir, cleanup } = tmpWork();
  try {
    const changes = path.join(dir, "changes");
    const state = path.join(dir, "state.json");
    const inc = writeFixture(dir, "incident.json", { ...incidentRound, prev: prevIncident });
    const green = writeFixture(dir, "green.json", greenRound);
    runCli(["--fixture", inc, "--state", state, "--changes-dir", changes]);
    for (let i = 0; i < 3; i += 1) runCli(["--fixture", inc, "--state", state, "--changes-dir", changes]);
    assert.equal(readdirSync(changes).filter((n) => n.startsWith("ops-incident-")).length, 1, "must not open a second card for the same key");
    // two healthy rounds → recovered note appended, change dir kept
    runCli(["--fixture", green, "--state", state, "--changes-dir", changes]);
    const out2 = runCli(["--fixture", green, "--state", state, "--changes-dir", changes]);
    assert.equal(out2.outcomes[0].action, "recovered");
    const cdir = path.join(changes, readdirSync(changes).find((n) => n.startsWith("ops-incident-")));
    const notes = readdirSync(path.join(cdir, "notes"));
    assert.ok(notes.some((n) => n.startsWith("recovered-")), `recovered note missing: ${notes}`);
    assert.ok(existsSync(path.join(cdir, "proposal.md")), "existing change dir must not be deleted");
  } finally { cleanup(); }
});

test("CLI: all-green fixture creates zero change dirs; --dry-run writes nothing", () => {
  const { dir, cleanup } = tmpWork();
  try {
    const changes = path.join(dir, "changes");
    const state = path.join(dir, "state.json");
    const green = writeFixture(dir, "green.json", greenRound);
    runCli(["--fixture", green, "--state", state, "--changes-dir", changes]);
    runCli(["--fixture", green, "--state", state, "--changes-dir", changes]);
    assert.equal(existsSync(changes) && readdirSync(changes).length > 0, false, "all green must not create changes");
    const inc = writeFixture(dir, "incident.json", { ...incidentRound, prev: prevIncident });
    const dry = runCli(["--dry-run", "--fixture", inc, "--state", path.join(dir, "dry-state.json"), "--changes-dir", path.join(dir, "dry-changes")]);
    assert.equal(dry.dryRun, true);
    assert.equal(existsSync(path.join(dir, "dry-state.json")), false);
    assert.equal(existsSync(path.join(dir, "dry-changes")), false);
  } finally { cleanup(); }
});

test("launchd installer: StartInterval 120, log path, --print / --uninstall, no k8s calls", () => {
  const installer = path.join(HERE, "install-tide-ops-probe-launchd.sh");
  const src = readFileSync(installer, "utf8");
  assert.match(src, /tide-ops-probe/);
  assert.match(src, /StartInterval/);
  assert.match(src, /120/);
  assert.match(src, /tide-ops-probe\.log/);
  assert.doesNotMatch(src, /kubectl|kubeconfig/);
  const auth = execFileSync("bash", ["-n", installer], { encoding: "utf8" });
  assert.equal(auth, "");
  const printed = execFileSync("bash", [installer, "--print"], { encoding: "utf8" });
  assert.match(printed, /cloud\.finddata\.tide-ops-probe/);
  assert.match(printed, /<key>StartInterval<\/key><integer>120<\/integer>/);
  assert.match(printed, /\.finddata\/logs\/tide-ops-probe\.log/);
});
