import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  evaluatePlatformFreedom,
  evaluatePlatformManifest,
} from "../lib/platform-unpin.js";

const CLI = path.join(import.meta.dirname, "check-platform-unpin.mjs");

const LABEL_MANIFEST = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: platform
spec:
  template:
    spec:
      # 2026-12-26 解钉：
      # nodeSelector:
      #   kubernetes.io/hostname: node-a
      nodeSelector:
        fd-role: platform-host
`;

const PINNED_MANIFEST = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: platform
spec:
  template:
    spec:
      nodeSelector:
        kubernetes.io/hostname: node-a
`;

function node(name, { ready = true, unschedulable = false, role = "platform-host", taints = [] } = {}) {
  const labels = role ? { "fd-role": role } : {};
  return {
    metadata: { name, labels },
    spec: { unschedulable, taints },
    status: { conditions: [{ type: "Ready", status: ready ? "True" : "False" }] },
  };
}

function pod(name, nodeName, phase = "Running") {
  return {
    metadata: { name, labels: { "app.kubernetes.io/name": "platform" } },
    spec: { nodeName },
    status: { phase },
  };
}

function k8sList(items) {
  return { items };
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "platform-unpin-test-"));
}

test("A2: pinned kubernetes.io/hostname manifest is red and names the pin", () => {
  const res = evaluatePlatformManifest(PINNED_MANIFEST);
  assert.equal(res.ok, false);
  assert.equal(res.selector["kubernetes.io/hostname"], "node-a");
  assert.match(res.problems.join("; "), /单节点 hostname 固定值.*node-a/);
});

test("A2: label selector manifest passes; commented old pin is ignored", () => {
  const res = evaluatePlatformManifest(LABEL_MANIFEST);
  assert.equal(res.ok, true, res.problems.join("; "));
  assert.deepEqual(res.selector, { "fd-role": "platform-host" });
});

test("A2: live deploy selector still pinned (or differs from manifest) is red", () => {
  const pinned = evaluatePlatformManifest(LABEL_MANIFEST, { liveSelector: { "kubernetes.io/hostname": "node-a" } });
  assert.equal(pinned.ok, false);
  assert.match(pinned.problems.join("; "), /live deploy nodeSelector 含单节点 hostname/);
  const drift = evaluatePlatformManifest(LABEL_MANIFEST, { liveSelector: { "fd-role": "other" } });
  assert.equal(drift.ok, false);
  assert.match(drift.problems.join("; "), /不一致/);
});

test("A1: label selector + two labelled Ready nodes + pod Running + 200 → failover node available", () => {
  const res = evaluatePlatformFreedom({
    manifestText: LABEL_MANIFEST,
    nodes: k8sList([node("node-a"), node("node-b"), node("node-c", { role: null })]),
    pods: k8sList([pod("platform-abc", "node-a")]),
    httpStatus: 200,
  });
  assert.equal(res.ok, true, res.problems.join("; "));
  assert.deepEqual(res.labelledNodes.sort(), ["node-a", "node-b"]);
  assert.deepEqual(res.schedulableNodes.sort(), ["node-a", "node-b"]);
  assert.deepEqual(res.podNodes, ["node-a"]);
  assert.deepEqual(res.failoverNodes, ["node-b"]);
});

test("A1: after cordon/taint of original node the pod runs on the other Ready node + 200", () => {
  const cordoned = evaluatePlatformFreedom({
    manifestText: LABEL_MANIFEST,
    nodes: k8sList([node("node-a", { unschedulable: true }), node("node-b")]),
    pods: k8sList([pod("platform-abc", "node-b")]),
    httpStatus: 200,
  });
  assert.equal(cordoned.ok, true, cordoned.problems.join("; "));
  assert.deepEqual(cordoned.podNodes, ["node-b"]);
  assert.deepEqual(cordoned.outLabelledNodes, ["node-a"]);

  const diskPressure = evaluatePlatformFreedom({
    manifestText: LABEL_MANIFEST,
    nodes: k8sList([
      node("node-a", { taints: [{ key: "node.kubernetes.io/disk-pressure", effect: "NoSchedule" }] }),
      node("node-b"),
    ]),
    pods: k8sList([pod("platform-abc", "node-b")]),
    httpStatus: 200,
  });
  assert.equal(diskPressure.ok, true, diskPressure.problems.join("; "));
  assert.deepEqual(diskPressure.podNodes, ["node-b"]);
});

test("A1: single labelled node is red (no second host for failover)", () => {
  const res = evaluatePlatformFreedom({
    manifestText: LABEL_MANIFEST,
    nodes: k8sList([node("node-a"), node("node-c", { role: null })]),
    pods: k8sList([pod("platform-abc", "node-a")]),
    httpStatus: 200,
  });
  assert.equal(res.ok, false);
  assert.match(res.problems.join("; "), /打标签节点 1 个（需 ≥2）/);
  assert.match(res.problems.join("; "), /无其他可接管节点/);
});

test("A1: pod Pending / wrong node / non-200 endpoint are red", () => {
  const pending = evaluatePlatformFreedom({
    manifestText: LABEL_MANIFEST,
    nodes: k8sList([node("node-a"), node("node-b")]),
    pods: k8sList([pod("platform-abc", "", "Pending")]),
    httpStatus: 200,
  });
  assert.equal(pending.ok, false);
  assert.match(pending.problems.join("; "), /未在匹配选择器的可调度 Ready 节点 Running/);

  const badHttp = evaluatePlatformFreedom({
    manifestText: LABEL_MANIFEST,
    nodes: k8sList([node("node-a"), node("node-b")]),
    pods: k8sList([pod("platform-abc", "node-a")]),
    httpStatus: 502,
  });
  assert.equal(badHttp.ok, false);
  assert.match(badHttp.problems.join("; "), /HTTP 502 ≠ 200/);

  const failedOver = evaluatePlatformFreedom({
    manifestText: LABEL_MANIFEST,
    nodes: k8sList([node("node-a"), node("node-b", { ready: false })]),
    pods: k8sList([pod("platform-abc", "node-a")]),
    httpStatus: 200,
  });
  assert.equal(failedOver.ok, true, failedOver.problems.join("; "));
  assert.deepEqual(failedOver.outLabelledNodes, ["node-b"]);

  const noneSchedulable = evaluatePlatformFreedom({
    manifestText: LABEL_MANIFEST,
    nodes: k8sList([node("node-a", { ready: false }), node("node-b", { ready: false })]),
    pods: k8sList([pod("platform-abc", "node-a")]),
    httpStatus: 200,
  });
  assert.equal(noneSchedulable.ok, false);
  assert.match(noneSchedulable.problems.join("; "), /可调度 Ready 节点 0 个/);
});

test("CLI fixture mode exits 0 on green fixture and 1 on pinned manifest", () => {
  const dir = tmpDir();
  const manifest = path.join(dir, "platform.yaml");
  const nodesFile = path.join(dir, "nodes.json");
  const podsFile = path.join(dir, "pods.json");
  fs.writeFileSync(manifest, LABEL_MANIFEST);
  fs.writeFileSync(nodesFile, JSON.stringify(k8sList([node("node-a"), node("node-b")])));
  fs.writeFileSync(podsFile, JSON.stringify(k8sList([pod("platform-abc", "node-a")])));

  const ok = spawnSync(process.execPath, [CLI, "--manifest", manifest, "--nodes", nodesFile, "--pods", podsFile, "--http-status", "200", "--json"], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const parsed = JSON.parse(ok.stdout);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.failoverNodes, ["node-b"]);

  fs.writeFileSync(manifest, PINNED_MANIFEST);
  const bad = spawnSync(process.execPath, [CLI, "--manifest", manifest, "--nodes", nodesFile, "--pods", podsFile, "--http-status", "200"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /单节点 hostname 固定值/);
});