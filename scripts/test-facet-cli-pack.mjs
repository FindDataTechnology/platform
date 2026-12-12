// ── facet CLI: pack capability without the dashboard (pack-headless D8) ─────
//
//   node --test scripts/test-facet-cli-pack.mjs
//
// Pins the two headless entries:
//   · `facet chat --pack <local manifest|dir> [--agent <id>] --prompt` runs ONE
//     turn through the kernel session; the pack's persona rides the system
//     prompt (asserted on the wire body the model stub receives) and its skills
//     are materialized under the session workspace;
//   · a multi-agent pack defaults to its FIRST agent and names the rest;
//   · `facet run --pack --role --task` reports path=local when the role does
//     not declare a2a (even if an endpoint is given), and path=a2a when it
//     does — the A2A stub receives a message/send carrying the task text;
//   · a wrong/absent role and an unknown pack fail with the concrete list.
//
// In-repo packs only (digital-twin: 1 agent + 2 inline skills + a2a;
// dev-review-team: 8 a2a agents), so the suite runs on any machine. The real
// tide-coding-roles acceptance is scripts/verify-facet-cli-pack-offline.mjs.

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

import { startMessagesStub } from "../packages/facet-kernel/scripts/messages-stub.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const CLI = path.join(REPO, "facet", "cli", "facet.js");
const DIGITAL_TWIN = path.join(REPO, "packs", "digital-twin");
const DEV_REVIEW = path.join(REPO, "packs", "dev-review-team");
const STUB_TEXT = "Hello from the local offline stub.";
const BYOK_KEY = "dummy-pack-cli-key";

const PROVIDER_ENV_KEYS = [
  "FACET_PROVIDER_BASE_URL", "FACET_PROVIDER_API_KEY", "FACET_API_KEY", "FACET_PROVIDER_MODEL", "FACET_MODEL",
  "FACET_PROVIDER_PATH", "FACET_LLM_KEY_PATH", "FACET_CREDENTIALS_PATH", "FACET_APPLIED_PATH", "FACET_INSTALLED_PATH",
  "FACET_LLM_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "LLM_API_KEY", "FACET_A2A_ENDPOINT", "FACET_A2A_TOKEN",
];

function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-pack-cli-"));
  const env = { ...process.env, HOME: home, FACET_HOME: home, FACET_LANG: "zh-CN", NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" };
  for (const key of PROVIDER_ENV_KEYS) delete env[key];
  return { home, env };
}

function writeProvider(home, doc) {
  const file = path.join(home, ".facet", "provider.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
}

function run(args, env, { timeout = 120_000 } = {}) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, ...args], { env, timeout }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr });
    });
    child.stdin?.end();
  });
}

function startA2AStub({ text }) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, body });
      let id = null;
      try { id = JSON.parse(body)?.id ?? null; } catch { /* the stub answers anyway */ }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { kind: "message", role: "assistant", parts: [{ kind: "text", text }] } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

// The market route of the SAME resolution: /api/packs/<id> for the manifest,
// then the versioned raw-md route for a skill whose body is not inline.
function startRegistryStub({ packId, version, manifest, skillName, skillBody }) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    const detailRoute = `/api/packs/${packId}`;
    const skillRoute = `/api/packs/${packId}/versions/${version}/skills/${skillName}.md`;
    if (req.method === "GET" && req.url === detailRoute) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: packId, name: "注册表单岗", version, manifest }));
      return;
    }
    if (req.method === "GET" && req.url === skillRoute) {
      res.writeHead(200, { "content-type": "text/markdown" });
      res.end(skillBody);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found", url: req.url }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

// A pack that declares no serving contract: the role must stay local even when
// an endpoint is supplied by mistake.
function writeSoloPack(home) {
  const dir = path.join(home, "solo-pack");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify({
    name: "临时单岗包",
    agents: [{ id: "solo", name: "单岗", persona: "你是临时单岗：只按包内技能回一句话。" }],
    skills: [{ name: "solo-skill", description: "单岗技能", content: "# 单岗技能\n\n按此技能执行。" }],
    mcpServers: [],
  }, null, 2)}\n`);
  return dir;
}

test("pack helpers: local dir resolves, default = single agent, prompt carries persona + skill body", async () => {
  const { resolvePack, selectPackAgent, packPersonaOf, buildPackSystemPrompt } = await import(pathToFileURL(CLI).href);
  const pack = await resolvePack(DIGITAL_TWIN);
  assert.equal(pack.source.kind, "local", "a directory with manifest.json is the offline form");
  assert.equal(pack.id, "digital-twin");
  assert.equal(pack.manifest.agents.length, 1);

  const selection = selectPackAgent(pack, null);
  assert.equal(selection.agent.id, "mentor", "single agent is the default");
  assert.equal(selection.explicit, false);

  const persona = packPersonaOf(pack, selection.agent);
  assert.match(persona.text, /你是数智分身导师/, "role persona is the source");
  assert.equal(persona.source, "agents[mentor].persona");

  const prompt = buildPackSystemPrompt({
    pack,
    agent: selection.agent,
    persona,
    skills: pack.manifest.skills.map((s) => ({ name: s.name, description: s.description, body: s.content })),
    mcpTools: {},
    mcpServers: [],
    root: "/tmp/pack-root",
  });
  assert.match(prompt, /你是数智分身导师/, "persona leads the prompt");
  assert.match(prompt, /### 技能 digital-twin-guide/, "skill body is injected");
  assert.match(prompt, /# 数智分身：把用户的知识变成一个可发布的 AI 分身/, "the skill's actual text, not just its name");

  const multi = await resolvePack(DEV_REVIEW);
  const first = selectPackAgent(multi, null);
  assert.equal(first.agent.id, "code-reviewer", "multi-agent default is the first declared agent");
  assert.equal(first.agents.length, 8);
});

test("chat --pack: one turn returns text, persona + skills land in the session workspace", async () => {
  const bodies = [];
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash", onRequest: (_entry, body) => bodies.push(body) });
  const { home, env } = sandbox();
  try {
    writeProvider(home, { baseUrl: stub.url, apiKey: BYOK_KEY, model: "deepseek-flash" });
    const r = await run(["chat", "--pack", DIGITAL_TWIN, "--prompt", "让分身导师说一句"], { ...env });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /数智分身/, "the pack banner names the pack");
    assert.match(r.stdout, /mentor/, "the chosen agent is named");
    assert.match(r.stdout, /\[turn ok · harness dsh .*pack digital-twin\/mentor/, "the turn reports the pack/agent");
    assert.ok(r.stdout.includes(STUB_TEXT), "the turn's text is printed");

    const root = path.join(home, ".facet", "chat", "workspace", ".facet", "pack", "digital-twin", "mentor");
    const personaFile = path.join(root, "persona.md");
    const skillFile = path.join(root, "skills", "digital-twin-guide", "SKILL.md");
    const promptFile = path.join(root, "system-prompt.md");
    assert.ok(fs.existsSync(personaFile), "persona.md materialized under the workspace");
    assert.ok(fs.existsSync(skillFile), "skills/<name>/SKILL.md materialized under the workspace");
    assert.ok(fs.existsSync(promptFile), "system-prompt.md records the injected bytes");
    assert.match(fs.readFileSync(personaFile, "utf8"), /你是数智分身导师/);
    assert.match(fs.readFileSync(skillFile, "utf8"), /# 数智分身：把用户的知识变成一个可发布的 AI 分身/);
    assert.match(fs.readFileSync(promptFile, "utf8"), /### 技能 digital-twin-guide/);

    const wire = stub.requests.filter((x) => /\/v1\/messages(\?|$)/.test(x.url ?? ""));
    assert.ok(wire.length >= 1, `a model request reached the stub (${JSON.stringify(stub.requests)})`);
    assert.equal(wire.every((x) => x.auth === "x-api-key"), true, "the BYOK key rode along");
    assert.ok(
      bodies.some((b) => b.includes("你是数智分身导师") && b.includes("# 数智分身：把用户的知识变成一个可发布的 AI 分身")),
      "the model request body carried BOTH the pack persona and the skill body",
    );
  } finally {
    await stub.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("chat --pack: multi-agent defaults to the first role, --agent selects, unknown agent lists the ids", async () => {
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash" });
  const { home, env } = sandbox();
  try {
    writeProvider(home, { baseUrl: stub.url, apiKey: BYOK_KEY, model: "deepseek-flash" });
    const dflt = await run(["chat", "--pack", DEV_REVIEW, "--prompt", "x"], env);
    assert.equal(dflt.code, 0, dflt.stderr);
    assert.match(dflt.stdout, /多岗包（8 岗）——默认第 1 岗/, "the default choice is stated, not silent");
    assert.match(dflt.stdout, /pack dev-review-team\/code-reviewer/);

    const picked = await run(["chat", "--pack", DEV_REVIEW, "--agent", "security-auditor", "--prompt", "x"], env);
    assert.equal(picked.code, 0, picked.stderr);
    assert.match(picked.stdout, /pack dev-review-team\/security-auditor/);
    assert.doesNotMatch(picked.stdout, /多岗包（8 岗）/, "an explicit --agent is not re-explained as a default");

    const bad = await run(["chat", "--pack", DEV_REVIEW, "--agent", "nope", "--prompt", "x"], env);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /没有--agent「nope」/, "the error names the flag");
    assert.match(bad.stderr, /code-reviewer/, "the error lists real role ids");
  } finally {
    await stub.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("chat --pack: a registry id resolves through /api/packs and fetches the skill body", async () => {
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash" });
  const packId = "pk-reg-1";
  const skillBody = "---\nname: reg-skill\ndescription: 注册表技能\n---\n\n# 注册表技能正文\n\n按市场正文执行。";
  const registry = await startRegistryStub({
    packId,
    version: 3,
    skillName: "reg-skill",
    skillBody,
    manifest: {
      name: "注册表单岗",
      agents: [{ id: "reg-role", name: "注册岗", persona: "你是注册表单岗角色：按包内技能回答。" }],
      skills: [{ name: "reg-skill", description: "注册表技能" }],
      mcpServers: [],
    },
  });
  const { home, env } = sandbox();
  try {
    writeProvider(home, { baseUrl: stub.url, apiKey: BYOK_KEY, model: "deepseek-flash" });
    const r = await run(["chat", "--pack", packId, "--base", registry.url, "--prompt", "x"], env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`registry:${registry.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "the banner names the registry source");
    assert.match(r.stdout, /pack pk-reg-1\/reg-role/);
    const skillFile = path.join(home, ".facet", "chat", "workspace", ".facet", "pack", packId, "reg-role", "skills", "reg-skill", "SKILL.md");
    assert.ok(fs.existsSync(skillFile), "the registry skill body materialized");
    assert.match(fs.readFileSync(skillFile, "utf8"), /# 注册表技能正文/);
    assert.deepEqual(
      registry.requests.map((x) => x.url),
      [`/api/packs/${packId}`, `/api/packs/${packId}/versions/3/skills/reg-skill.md`],
      "manifest first, then the versioned skill route — no other registry call",
    );
  } finally {
    await stub.close();
    await registry.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("run --pack: no a2a protocol stays local even when an endpoint is supplied", async () => {
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash" });
  const a2a = await startA2AStub({ text: "should-not-be-called" });
  const { home, env } = sandbox();
  try {
    writeProvider(home, { baseUrl: stub.url, apiKey: BYOK_KEY, model: "deepseek-flash" });
    const packDir = writeSoloPack(home);

    const local = await run(["run", "--pack", packDir, "--role", "solo", "--task", "回一句"], env);
    assert.equal(local.code, 0, local.stderr);
    assert.match(local.stdout, /路径  local（serving.protocol=未声明/);
    assert.match(local.stdout, /\[run ok · path=local/);
    assert.ok(local.stdout.includes(STUB_TEXT), "the local turn returned model text");
    assert.match(local.stdout, /任务  回一句/);

    const mixed = await run(["run", "--pack", packDir, "--role", "solo", "--task", "回一句", "--endpoint", a2a.url], env);
    assert.equal(mixed.code, 0, mixed.stderr);
    assert.match(mixed.stdout, /路径  local/, "an undeclared protocol cannot be shortcut by an endpoint");
    assert.equal(a2a.requests.length, 0, "the A2A stub was never called");
  } finally {
    await stub.close();
    await a2a.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("run --pack: declared a2a + endpoint → message/send to the role, path honestly a2a", async () => {
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash" });
  const a2a = await startA2AStub({ text: "A2A answer from the remote reviewer." });
  const { home, env } = sandbox();
  try {
    writeProvider(home, { baseUrl: stub.url, apiKey: BYOK_KEY, model: "deepseek-flash" });
    const task = "给这段鉴权中间件打分";
    const r = await run(["run", "--pack", DEV_REVIEW, "--role", "security-auditor", "--task", task, "--endpoint", a2a.url], env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /路径  a2a → http:\/\/127\.0\.0\.1:/);
    assert.match(r.stdout, /\[run ok · path=a2a · http 200/);
    assert.ok(r.stdout.includes("A2A answer from the remote reviewer."), "the remote text is printed");
    assert.equal(stub.requests.filter((x) => /\/v1\/messages/.test(x.url ?? "")).length, 0, "no local model call on the a2a path");

    assert.equal(a2a.requests.length, 1);
    const body = JSON.parse(a2a.requests[0].body);
    assert.equal(body.method, "message/send");
    assert.equal(body.params.message.parts[0].kind, "text");
    assert.equal(body.params.message.parts[0].text, task, "the task text rides verbatim");
  } finally {
    await stub.close();
    await a2a.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("run --pack: missing role/task and unknown role fail with concrete guidance", async () => {
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash" });
  const { home, env } = sandbox();
  try {
    writeProvider(home, { baseUrl: stub.url, apiKey: BYOK_KEY, model: "deepseek-flash" });
    const noRole = await run(["run", "--pack", DEV_REVIEW, "--task", "x"], env);
    assert.equal(noRole.code, 1);
    assert.match(noRole.stderr, /需要 --role/);

    const noTask = await run(["run", "--pack", DEV_REVIEW, "--role", "code-reviewer"], env);
    assert.equal(noTask.code, 1);
    assert.match(noTask.stderr, /需要 --task/);

    const ghost = await run(["run", "--pack", DEV_REVIEW, "--role", "ghost", "--task", "x"], env);
    assert.equal(ghost.code, 1);
    assert.match(ghost.stderr, /没有--role「ghost」/);
    assert.match(ghost.stderr, /code-reviewer/);

    const missing = await run(["run", "--pack", path.join(home, "no-such-pack"), "--role", "code-reviewer", "--task", "x"], env);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /pack 未找到/);

    const chatPositional = await run(["chat", "some-pack", "--prompt", "x"], env);
    assert.equal(chatPositional.code, 1);
    assert.match(chatPositional.stderr, /chat 不接受位置参数/, "the positional packRef refusal stands");
  } finally {
    await stub.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── packs --outdated / --target (reverse view + update precheck) ────────────

test("packs --outdated reports a newer market version without installing; --target reverse-filters", async () => {
  // Stub serves v2; installed row records v1 from the same base → outdated.
  const stub = await startRegistryStub({ packId: "p1", version: "2", manifest: { skills: [] }, skillName: "s", skillBody: "# s\n" });
  const { home, env } = sandbox();
  try {
    const installedDir = path.join(home, ".facet");
    fs.mkdirSync(installedDir, { recursive: true });
    fs.writeFileSync(path.join(installedDir, "installed.json"), JSON.stringify({
      installs: [
        { packId: "p1", name: "旧包", target: "claude-code", scope: "用户级", project: null, version: "1", base: stub.url, installedAt: "2026-01-01T00:00:00Z", manifest: { skills: [] } },
        { packId: "p2", name: "他包", target: "codex", scope: "用户级", project: null, version: "9", base: stub.url, installedAt: "2026-01-01T00:00:00Z", manifest: { skills: [] } },
      ],
    }));

    const out = await run(["packs", "--outdated", "--json"], { ...env });
    assert.equal(out.code, 0, out.stderr);
    const doc = JSON.parse(out.stdout);
    assert.equal(doc.checked, 2, "checks every install row");
    const p1 = doc.outdated.find((r) => r.packId === "p1");
    assert.ok(p1, "p1 is outdated (v1 → v2)");
    assert.equal(p1.installed, "1");
    assert.equal(p1.latest, "2");

    const byTarget = await run(["packs", "--target", "codex", "--json"], { ...env });
    const t = JSON.parse(byTarget.stdout);
    assert.equal(t.packs.length, 1, "only the codex row");
    assert.equal(t.packs[0].packId, "p2");

    const empty = await run(["packs", "--target", "noharness"], { ...env });
    assert.match(empty.stdout, /无安装记录/);
  } finally {
    await stub.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── disable / enable (bytes removed, record kept, restored) ──────────────────

test("disable removes bytes but keeps the record; packs shows disabled; enable restores", async () => {
  const stub = await startRegistryStub({ packId: "dp", version: "1", manifest: { skills: [{ name: "s1", description: "d" }] }, skillName: "s1", skillBody: "# s1\n" });
  const { home, env } = sandbox();
  try {
    // install from stub → bytes + record
    const inst = await run(["install", "dp", "--target", "claude-code", "--base", stub.url, "--write-mcp"], { ...env });
    assert.equal(inst.code, 0, inst.stderr || inst.stdout);
    const skillMd = path.join(home, ".claude", "skills", "s1", "SKILL.md");
    assert.ok(fs.existsSync(skillMd), "skill bytes installed");

    // disable → bytes gone, record kept (disabled)
    const dis = await run(["disable", "dp", "--target", "claude-code"], { ...env });
    assert.equal(dis.code, 0, dis.stderr || dis.stdout);
    assert.equal(fs.existsSync(skillMd), false, "bytes retracted");
    const listAfter = await run(["packs", "--json"], { ...env });
    const row = JSON.parse(listAfter.stdout).packs.find((p) => p.packId === "dp");
    assert.ok(row && row.disabled === true, "record kept + disabled");

    // enable → bytes back, disabled cleared
    const en = await run(["enable", "dp", "--target", "claude-code"], { ...env });
    assert.equal(en.code, 0, en.stderr || en.stdout);
    assert.ok(fs.existsSync(skillMd), "bytes restored");
    const listAgain = await run(["packs", "--json"], { ...env });
    const row2 = JSON.parse(listAgain.stdout).packs.find((p) => p.packId === "dp");
    assert.equal(row2.disabled, false, "disabled cleared");

    // --outdated skips a disabled row (no live bytes to update): disable again, bump, check
    await run(["disable", "dp", "--target", "claude-code"], { ...env });
    const outd = await run(["packs", "--outdated", "--json"], { ...env });
    const od = JSON.parse(outd.stdout);
    assert.equal(od.outdated.some((r) => r.packId === "dp"), false, "disabled pack not in outdated");
  } finally {
    await stub.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
