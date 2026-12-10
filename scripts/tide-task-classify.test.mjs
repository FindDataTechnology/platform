// classifyOpenTasks: pure classifier + must-fire on the real backlog.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { classifyOpenTasks, isEnvGatedOnly } from "./tide-task-classify.mjs";

const REPO = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), "..");

test("pure: mixes codeable and env-gated correctly", () => {
  const md = [
    "- [ ] 1.1 `foo.js`: 实现 bar 的纯函数 + 单测",
    "- [ ] 1.2 在真机上验证 foo 生效",
    "- [ ] 2.1 跑 GitHub 公开仓 CI 绿",
  ].join("\n");
  const r = classifyOpenTasks(md);
  assert.deepEqual(r.codeable.map((t) => t.id), ["1.1"]);
  assert.deepEqual(r.envGated.map((t) => t.id), ["1.2", "2.1"]);
});

test("pure: all-codeable file classifies env-gated empty; isEnvGatedOnly false", () => {
  const md = "- [ ] 1.1 写代码\n- [ ] 1.2 加单测";
  const r = classifyOpenTasks(md);
  assert.equal(r.envGated.length, 0);
  assert.equal(isEnvGatedOnly(md), false);
});

test("pure: env-only file -> isEnvGatedOnly true", () => {
  assert.equal(isEnvGatedOnly("- [ ] 1.1 真机验收"), true);
});

test("live-round-trip tasks are env-gated (real turn / BYOK / offline drill)", () => {
  const md = [
    "- [ ] 2.2 契约测试：真实 `claude-code-acp` + 用户 BYOK provider 跑通一轮 turn",
    "- [ ] 2.3 断网演练：不连词元/平台，仅凭用户 baseUrl + apiKey 跑通一轮",
    "- [ ] 5.1 无壹座机器、ACP adapter、用户 BYOK provider、断网 → 一轮 turn 成立",
    "- [ ] 1.1 写一个纯函数 + 单测",
  ].join("\n");
  const r = classifyOpenTasks(md);
  assert.deepEqual(r.codeable.map((t) => t.id), ["1.1"]);
  assert.deepEqual(r.envGated.map((t) => t.id), ["2.2", "2.3", "5.1"]);
});

test("MUST FIRE on the real backlog: classifier separates the 27 in-flight changes", () => {
  const dir = path.join(REPO, "openspec/changes");
  const changes = fs.readdirSync(dir).filter((c) => c !== "archive" && fs.existsSync(path.join(dir, c, "tasks.md")));
  let envOnly = 0, code = 0, mixed = 0;
  let agentSupervisorCode = null;
  for (const c of changes) {
    const r = classifyOpenTasks(fs.readFileSync(path.join(dir, c, "tasks.md"), "utf8"));
    const tot = r.codeable.length + r.envGated.length;
    if (tot === 0) continue;
    if (r.codeable.length === 0) envOnly++;
    else if (r.envGated.length > 0) mixed++;
    else code++;
    if (c === "agent-session-supervisor") agentSupervisorCode = r.codeable.length;
  }
  // It must NOT collapse to one bucket (that would be "no discrimination").
  assert.ok(code >= 5, `expected several pure-code changes, got ${code}`);
  assert.ok(envOnly >= 8, `expected several env-only changes, got ${envOnly}`);
  assert.ok(mixed >= 3, `expected mixed changes, got ${mixed}`);
  // agent-session-supervisor is a pure-code big one (0 env-gated).
  assert.ok(agentSupervisorCode >= 25, `agent-session-supervisor should be codeable-heavy, got ${agentSupervisorCode}`);
});
