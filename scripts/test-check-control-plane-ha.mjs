import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkManifests, countControlPlaneNodes, countEtcdMembers, evaluateQuorum } from "./check-control-plane-ha.mjs";

const script = path.join(import.meta.dirname, "check-control-plane-ha.mjs");

function fixtureNodes(roleNodes) {
  const items = [];
  for (let i = 1; i <= 8; i++) {
    const labels = {};
    if (roleNodes.includes(`cp${i}`)) labels["node-role.kubernetes.io/control-plane"] = "true";
    if (roleNodes.includes(`etcd${i}`)) labels["node-role.kubernetes.io/etcd"] = "true";
    items.push({ metadata: { name: `node-${i}`, labels } });
  }
  return JSON.stringify({ items });
}

const oldEtcd = `MEMBER ID         STATUS     IS LEARNER    PEERS
3d6f7a2b1c4e5f60  started    false         https://100.64.0.13:2380
`;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-ha-test-"));
}

function writeManifests(dir, { replicas = 2, hostNetwork = false, nodeSelector = false, anti = true, service = true, caddyUpstreams = 2, healthUri = true }) {
  for (const comp of ["registry", "auth-server", "mcpgw"]) {
    const lines = [
      "apiVersion: apps/v1",
      "kind: Deployment",
      "metadata:",
      `  name: ${comp}`,
      "spec:",
      `  replicas: ${replicas}`,
      "  template:",
      "    spec:",
      ...(hostNetwork ? ["      hostNetwork: true"] : []),
      ...(nodeSelector ? ["      nodeSelector:", "        kubernetes.io/hostname: cheap-6"] : []),
      "      affinity:",
      ...(anti ? ["        podAntiAffinity:", "          preferredDuringSchedulingIgnoredDuringExecution:", "          - weight: 100"] : ["        podAffinity: {}"]),
      ...(service && comp !== "registry" ? ["---", "apiVersion: v1", "kind: Service", "metadata:", `  name: ${comp}`] : []),
    ];
    fs.writeFileSync(path.join(dir, `${comp}.yaml`), `${lines.join("\n")}\n`);
  }
  if (service) {
    fs.writeFileSync(path.join(dir, "registry-services.yaml"), "apiVersion: v1\nkind: Service\nmetadata:\n  name: registry\n");
  }
  const upstreams = caddyUpstreams >= 2 ? "100.64.0.9:31800 100.64.0.13:31800" : "100.64.0.13:18080";
  const caddy = [
    "http://mcp.finddatatech.cloud:8080 {",
    `\treverse_proxy ${upstreams} {`,
    ...(healthUri ? ["\t\thealth_uri /healthz"] : []),
    "\t}",
    "}",
    "",
  ].join("\n");
  const caddyFile = path.join(dir, "Caddyfile");
  fs.writeFileSync(caddyFile, caddy);
  return caddyFile;
}

test("fixture 1/1 现状判红且点名两个缺口", () => {
  const dir = tmpDir();
  const nodes = path.join(dir, "nodes.json");
  const etcd = path.join(dir, "etcd.txt");
  fs.writeFileSync(nodes, fixtureNodes(["cp6", "etcd6"]));
  fs.writeFileSync(etcd, oldEtcd);
  let out = "";
  let code = 0;
  try {
    execFileSync("node", [script, "--nodes", nodes, "--etcd", etcd], { encoding: "utf8" });
  } catch (err) {
    code = err.status;
    out = err.stdout;
  }
  assert.equal(code, 1);
  assert.match(out, /control-plane-nodes=1 < 3/);
  assert.match(out, /etcd-members=1 < 3/);
});

test("3/3 fixture 判绿", () => {
  assert.deepEqual(evaluateQuorum({ controlPlaneNodes: 3, etcdMembers: 3 }), {
    ok: true, controlPlaneNodes: 3, etcdMembers: 3, gaps: [],
  });
});

test("node 标签计数支持 k8s list 与裸数组", () => {
  assert.equal(countControlPlaneNodes(fixtureNodes(["cp6", "cp7", "cp8"])), 3);
  const arr = JSON.parse(fixtureNodes(["cp6", "cp7", "cp8"])).items;
  assert.equal(countControlPlaneNodes(arr), 3);
});

test("etcd member list 忽略表头与空行", () => {
  const text = `MEMBER ID         STATUS     IS LEARNER    PEERS\n3d6f  started false https://a\n4a7b  started false https://b\n\n`;
  assert.equal(countEtcdMembers(text), 2);
});

test("--manifests 旧清单判红并点名", () => {
  const dir = tmpDir();
  const caddy = writeManifests(dir, { replicas: 1, hostNetwork: true, nodeSelector: true, anti: false, service: false, caddyUpstreams: 1, healthUri: false });
  let out = "";
  let code = 0;
  try {
    execFileSync("node", [script, "--manifests", dir, "--caddy", caddy], { encoding: "utf8" });
  } catch (err) {
    code = err.status;
    out = err.stdout;
  }
  assert.equal(code, 1);
  assert.match(out, /registry: replicas=1 < 2/);
  assert.match(out, /hostNetwork: true/);
  assert.match(out, /single-node nodeSelector/);
  assert.match(out, /missing podAntiAffinity/);
  assert.match(out, /caddy: mcp reverse_proxy upstreams=1/);
});

test("--manifests 新清单判绿", () => {
  const dir = tmpDir();
  const caddy = writeManifests(dir, {});
  const res = checkManifests(dir, caddy);
  assert.equal(res.ok, true, res.problems.join("; "));
});

test("缺 health_uri 判红", () => {
  const dir = tmpDir();
  const caddy = writeManifests(dir, { caddyUpstreams: 2, healthUri: false });
  const res = checkManifests(dir, caddy);
  assert.equal(res.ok, false);
  assert.match(res.problems.join(";"), /upstreams=2 \(need >=2 with health_uri\)/);
});

test("用法错误 exit 2", () => {
  let code = 0;
  try {
    execFileSync("node", [script], { encoding: "utf8" });
  } catch (err) {
    code = err.status;
  }
  assert.equal(code, 2);
});