// us-credentials-node-scope 的回归：镜像策略按 agent:node:* 场景粒度细化
//   1) 节点 agent 只能读「scope 命中本机声明主机」的凭据 + tide 账本（要 DSN 才能发 mirror）
//   2) 别的节点的凭据：同一台节点读不到（即便镜像层出问题，RBAC 也拦得住）
//   3) 非节点 agent 会话行为保持不变：fleet 可读、fleet 外拒绝
//   4) deny 优先：root 口令农场（cred-china-cheap*）对任何 agent 都读不到，节点也不例外
//   5) 每个节点的策略必须能被 validatePolicy 接受（写错就装不到机器上）
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { decideCredential } from "../lib/credential-vault.js";
import { validatePolicy } from "../lib/rbac-decision.js";

const REPO = path.resolve(import.meta.dirname, "..");
const POLICIES = JSON.parse(fs.readFileSync(path.join(REPO, "config/rbac/credentials.policies.json"), "utf8"));

const FLEET = {
  "node:win-admin": ["windows-admin", "<admin-host-ip>"],
  "node:win-laptop-acp": ["windows-laptop", "<windows-host-ip>"],
  "node:win-xinru2": ["<xinru1-host>", "134.175.147.84"],
  "node:win-xinru3": ["<xinru2-host>", "111.230.147.208"],
  "node:win-chengsi-srv": ["<chengsi-host>", "124.220.7.175"],
};

function decide({ principal, resource = "cred-x", action = "credential.read", scope = {} }) {
  return decideCredential(
    { principal, action, resource, scope },
    { env: { FACET_CRED_DIR: path.join(REPO, "config/rbac") }, policies: POLICIES },
  );
}

test("policies: 每条都能过 validatePolicy", () => {
  for (const p of POLICIES) {
    const r = validatePolicy(p);
    assert.equal(r.ok, true, `${p.id} 策略非法：${JSON.stringify(r.errors)}`);
  }
  const ids = POLICIES.map((p) => p.id);
  for (const node of Object.keys(FLEET)) {
    assert.ok(ids.includes(`cred-node-read-${node.replace(/^node:/, "")}`), `缺 ${node} 的细化策略`);
  }
});

test("node-scope: 节点只能读自己声明主机的凭据", () => {
  for (const [node, hosts] of Object.entries(FLEET)) {
    for (const [otherNode, otherHosts] of Object.entries(FLEET)) {
      for (const h of otherHosts) {
        const own = hosts.includes(h);
        const d = decide({ principal: `agent:${node}`, scope: { hosts: [h] } });
        assert.equal(
          d.allow,
          own,
          `${node} 读 ${h}（${otherNode} 的主机）应为 ${own ? "allow" : "deny"}，实际 ${d.reason}`,
        );
      }
    }
  }
});

test("node-scope: 有 tide 空间的凭据（镜像 DSN）对每个节点都开放", () => {
  for (const node of Object.keys(FLEET)) {
    const d = decide({ principal: `agent:${node}`, resource: "cred-fleet-store", scope: { spaces: ["tide"] } });
    assert.equal(d.allow, true, `${node} 必须能取到镜像 DSN，否则 mirror 直接不可用`);
  }
});

test("node-scope: 非节点 agent 会话仍是 fleet 可读 / fleet 外拒绝", () => {
  assert.equal(decide({ principal: "agent:slot-7", scope: { hosts: ["windows-laptop"] } }).allow, true);
  assert.equal(decide({ principal: "agent:slot-7", scope: { hosts: ["node-3"] } }).allow, false);
  assert.equal(decide({ principal: "agent:slot-7", scope: {} }).allow, false, "无 scope 的凭据不能给 agent 明文");
});

test("node-scope: 节点读不到本机之外的空 scope 凭据（不放宽成通读）", () => {
  const d = decide({ principal: "agent:node:win-xinru2", scope: {} });
  assert.equal(d.allow, false);
});

test("node-scope: deny 优先——root 口令农场对节点同样读不到", () => {
  for (const node of Object.keys(FLEET)) {
    const d = decide({ principal: `agent:${node}`, resource: "cred-china-cheap", scope: { hosts: ["windows-admin"] } });
    assert.equal(d.allow, false, `${node} 不应读到 root 口令`);
  }
});

test("node-scope: 元数据仍对所有 agent 开放（看不到明文，但能看见有什么）", () => {
  for (const node of Object.keys(FLEET)) {
    const d = decide({ principal: `agent:${node}`, action: "credential.read", resource: "metadata" });
    assert.equal(d.allow, true);
  }
});

test("node-scope: 节点没有写权限", () => {
  for (const node of Object.keys(FLEET)) {
    const d = decide({ principal: `agent:${node}`, action: "credential.write", scope: { spaces: ["tide"] } });
    assert.equal(d.allow, false);
  }
});
