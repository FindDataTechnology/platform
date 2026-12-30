// ── A3：策略播种模板的角色裁决口径（acp-chat / facet-host）──
// 播种 CLI 按 rbac-onboarding plan 的 policyTemplates 幂等写入；
// 这里锁住生产实证引用到的角色裁决：viewer 读 allow / 写 rule-publish 无 allow（default-deny），
// coder 写 file-write allow / 写 rule-publish 无 allow，facet-host operator 写 zhiyu-im-bridge allow。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function planFor(service) {
  const out = execFileSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", service, "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    // facet-host 的 plan JSON 约 1.6MB，超过 execFileSync 默认 1MB maxBuffer。
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function allows(plan, role, resource) {
  return (plan.policyTemplates || []).some(
    (t) =>
      t.effect === "allow" &&
      t.role === role &&
      t.principal?.kind === "role" &&
      t.principal?.id === role &&
      t.resource === resource,
  );
}

test("策略播种模板锁住 acp-chat 与 facet-host 的角色裁决口径", () => {
  const acp = planFor("acp-chat");
  assert.equal(allows(acp, "viewer", "api:acp-chat/harnesses-list"), true);
  assert.equal(allows(acp, "viewer", "api:acp-chat/rule-publish"), false);
  assert.equal(allows(acp, "coder", "api:acp-chat/file-write"), true);
  assert.equal(allows(acp, "coder", "api:acp-chat/rule-publish"), false);
  assert.equal(allows(acp, "admin", "api:acp-chat/rule-publish"), true);

  const host = planFor("facet-host");
  assert.equal(allows(host, "viewer", "api:facet-host/acp-chat-files"), true);
  const writeResource = "api:facet-host/zhiyu-im-bridge-bots-bot-id-room-put";
  assert.equal(allows(host, "operator", writeResource), true);
  assert.equal(allows(host, "viewer", writeResource), false);
  const opRoomPut = host.policyTemplates.find((t) => t.role === "operator" && t.resource === writeResource);
  assert.deepEqual(opRoomPut?.actions, ["update"]);
  assert.equal(opRoomPut?.effect, "allow");
});