// ── facet CLI: BYOK provider store + harness auto-discovery ──────────────────
//
//   node --test scripts/test-facet-cli-provider.mjs
//
// Pins facet-cli-local-host tasks 1.1-1.3 / 2.1-2.3:
//   · `facet provider --base-url --api-key --model` writes ~/.facet/provider.json
//     with 0600; `--show` echoes masked (never the full key); `--clear` removes.
//   · Resolution order: command/env explicit > provider.json > platform token
//     key (facet key provision's sk-) > none. A tier that gives half a
//     credential errors instead of silently falling through; none prints
//     "未配置 provider" with the three concrete paths.
//   · detectInstalledHarnesses(): zero / unique / multi-hit over SKILLS_SUBDIR.
//   · install without --target: unique hit is used, multiple are listed and
//     require --target, --target always overrides.
//
// Spawn-level for the CLI faces (the script is a self-contained bin), plus a
// direct module import for the pure resolution/discovery functions. Every
// sandbox is a throwaway FACET_HOME — the real ~/.facet is never touched.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const CLI = path.resolve(import.meta.dirname, "..", "facet", "cli", "facet.js");
const CLI_URL = pathToFileURL(CLI).href;

const FULL_KEY = "dummy-cli-byok-key";

/** A throwaway home; `hits` are dotdirs (relative) that should "exist". */
function sandbox(hits = []) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-provider-"));
  for (const dir of hits) fs.mkdirSync(path.join(home, dir), { recursive: true });
  // Pin zh-CN: the CLI is i18n; these assertions quote the zh catalog. An English
  // dev shell otherwise flips every message and the test reads red for wording.
  const env = { ...process.env, HOME: home, FACET_HOME: home, FACET_LANG: "zh-CN", LANG: "zh_CN.UTF-8", NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" };
  // The parent shell may carry provider/platform creds; a sandbox must start bare.
  for (const key of [
    "FACET_PROVIDER_BASE_URL", "FACET_PROVIDER_API_KEY", "FACET_API_KEY", "FACET_PROVIDER_MODEL", "FACET_MODEL",
    "FACET_PROVIDER_PATH", "FACET_LLM_KEY_PATH", "FACET_CREDENTIALS_PATH", "FACET_APPLIED_PATH", "FACET_INSTALLED_PATH",
    "FACET_LLM_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "LLM_API_KEY",
  ]) delete env[key];
  return { home, env };
}

function run(args, env, { stdin } = {}) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, ...args], { env, timeout: 20000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr });
    });
    // No TTY in this harness; make the absence explicit rather than inherited.
    child.stdin?.end();
    void stdin;
  });
}

const providerFile = (home) => path.join(home, ".facet", "provider.json");
const llmKeyFile = (home) => path.join(home, ".facet", "llm-key.json");

function writeJson(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n");
}

// ── 1.1 + 1.3: the provider file round-trips, 0600, masked, clearable ───────

test("provider: write lands 0600, --show masks, --clear removes", async () => {
  const { home, env } = sandbox();
  const file = providerFile(home);

  const write = await run(["provider", "--base-url", "https://api.example.com/v1/", "--api-key", FULL_KEY, "--model", "deepseek-chat"], env);
  assert.equal(write.code, 0, write.stderr);
  assert.ok(fs.existsSync(file), "provider.json exists");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "0600 on disk");
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(doc.baseUrl, "https://api.example.com/v1", "trailing slash trimmed");
  assert.equal(doc.apiKey, FULL_KEY);
  assert.equal(doc.model, "deepseek-chat");
  assert.equal(write.stdout.includes(FULL_KEY), false, "the write never echoes the full key");
  assert.match(write.stdout, new RegExp(`${FULL_KEY.slice(0, 4)}…${FULL_KEY.slice(-4)}`), "masked echo");

  // A one-field edit merges with the stored document instead of wiping the key.
  const edit = await run(["provider", "--model", "deepseek-reasoner"], env);
  assert.equal(edit.code, 0, edit.stderr);
  const edited = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(edited.model, "deepseek-reasoner");
  assert.equal(edited.apiKey, FULL_KEY, "key preserved across a partial write");
  assert.equal(edited.baseUrl, "https://api.example.com/v1");

  const show = await run(["provider", "--show"], env);
  assert.equal(show.code, 0, show.stderr);
  assert.equal(show.stdout.includes(FULL_KEY), false, "--show never prints the full key");
  assert.match(show.stdout, new RegExp(`${FULL_KEY.slice(0, 4)}…${FULL_KEY.slice(-4)}`));
  assert.match(show.stdout, /https:\/\/api\.example\.com\/v1/);
  assert.match(show.stdout, /deepseek-reasoner/);
  assert.match(show.stdout, /provider-file/, "effective tier is named");
  assert.match(show.stdout, /不触达平台/, "BYOK is stated as offline");

  const clear = await run(["provider", "--clear"], env);
  assert.equal(clear.code, 0, clear.stderr);
  assert.equal(fs.existsSync(file), false, "--clear removes the file");

  const after = await run(["provider", "--show"], env);
  assert.equal(after.code, 0);
  assert.match(after.stdout, /未配置 provider/, "empty state is explicit");
  assert.match(after.stdout, /provider\.json（0600）/, "names the provider path");
  assert.match(after.stdout, /llm-key\.json/, "names the platform-token path");
});

test("provider: guards — half config errors, wgk- is refused, bad URL is refused", async () => {
  const { home, env } = sandbox();
  const bare = await run(["provider", "--model", "only-a-model"], env);
  assert.notEqual(bare.code, 0, "model alone cannot make a provider");
  assert.match(bare.stderr, /--base-url 与 --api-key/);
  assert.equal(fs.existsSync(providerFile(home)), false, "nothing written");

  const wgk = await run(["provider", "--base-url", "https://api.example.com", "--api-key", "wgk-caller-key-123456"], env);
  assert.notEqual(wgk.code, 0);
  assert.match(wgk.stderr, /工具面调用键/);
  assert.equal(fs.existsSync(providerFile(home)), false);

  const badUrl = await run(["provider", "--base-url", "ftp://nope", "--api-key", FULL_KEY], env);
  assert.notEqual(badUrl.code, 0);
  assert.match(badUrl.stderr, /http\(s\)/);
});

// ── 1.2: resolution order, tier by tier (module import, sandboxed home) ─────

test("resolveProvider: explicit > env > provider.json > platform > none", async () => {
  const mod = await import(CLI_URL);
  const { home } = sandbox();

  // none — nothing anywhere.
  assert.equal(await mod.resolveProvider({ flags: {}, env: {}, home }), null, "bare home resolves to null (no silent platform)");
  const missing = mod.providerMissingMessage(home);
  assert.match(missing, /未配置 provider/);
  assert.match(missing, /provider\.json/, "path 1 printed");
  assert.match(missing, /llm-key\.json/, "path 3 printed");
  assert.match(missing, /wgk-/, "the tool-key domain is called out");

  // platform tier — the token-gateway sk- from `facet key provision`.
  writeJson(llmKeyFile(home), { key: "sk-platform-9999", router: "https://router.example", name: "t" });
  const platform = await mod.resolveProvider({ flags: {}, env: {}, home });
  assert.equal(platform.source, "platform");
  assert.equal(platform.platform, true, "labelled as platform, never as BYOK");
  assert.equal(platform.baseUrl, "https://router.example");
  assert.equal(platform.apiKey, "sk-platform-9999");
  assert.equal(platform.model, mod.DEFAULT_PROVIDER_MODEL, "model falls back to the default");

  // provider.json beats the platform token.
  writeJson(providerFile(home), { baseUrl: "https://byok.example/v1", apiKey: "sk-file", model: "m-file" });
  const file = await mod.resolveProvider({ flags: {}, env: {}, home });
  assert.equal(file.source, "provider-file");
  assert.equal(file.platform, false);
  assert.equal(file.apiKey, "sk-file");

  // env beats provider.json.
  const fromEnv = await mod.resolveProvider({
    flags: {},
    env: { FACET_PROVIDER_BASE_URL: "https://env.example", FACET_PROVIDER_API_KEY: "sk-env", FACET_PROVIDER_MODEL: "m-env" },
    home,
  });
  assert.equal(fromEnv.source, "env");
  assert.equal(fromEnv.apiKey, "sk-env");
  assert.equal(fromEnv.model, "m-env");

  // explicit flags beat env (and the file).
  const explicit = await mod.resolveProvider({
    flags: { baseUrl: "https://flag.example", apiKey: "sk-flag", model: "m-flag" },
    env: { FACET_PROVIDER_BASE_URL: "https://env.example", FACET_PROVIDER_API_KEY: "sk-env" },
    home,
  });
  assert.equal(explicit.source, "explicit");
  assert.equal(explicit.apiKey, "sk-flag");
  assert.equal(explicit.baseUrl, "https://flag.example");

  // Half a credential is an error, not a fall-through to another account.
  await assert.rejects(mod.resolveProvider({ flags: { apiKey: "sk-flag" }, env: {}, home }), /half the credentials|只给了一半凭证/);
  await assert.rejects(
    mod.resolveProvider({ flags: {}, env: { FACET_PROVIDER_BASE_URL: "https://env.example" }, home }),
    /half the credentials|只给了一半凭证/,
  );
});

test("provider --show names the platform tier when only the token key exists", async () => {
  const { home, env } = sandbox();
  writeJson(llmKeyFile(home), { key: "sk-platform-9999", router: "https://router.example" });
  const show = await run(["provider", "--show"], env);
  assert.equal(show.code, 0, show.stderr);
  assert.match(show.stdout, /platform/);
  assert.match(show.stdout, /非 BYOK/, "platform use is explicit");
  assert.match(show.stdout, /provider\.json（未配置）/, "the BYOK file is reported absent");
});

// ── 2.1 + 2.3: discovery over SKILLS_SUBDIR — zero / unique / multi ────────

test("detectInstalledHarnesses: zero, unique, multi (incl. nested dotdirs)", async () => {
  const mod = await import(CLI_URL);

  const zero = sandbox();
  assert.deepEqual(mod.detectInstalledHarnesses({ home: zero.home }), [], "zero hits");

  const unique = sandbox([".claude"]);
  const one = mod.detectInstalledHarnesses({ home: unique.home });
  assert.equal(one.length, 1);
  assert.equal(one[0].target, "claude-code");
  assert.equal(one[0].dir, path.join(unique.home, ".claude"));

  const multi = sandbox([".claude", ".cursor", ".config/opencode"]);
  const many = mod.detectInstalledHarnesses({ home: multi.home });
  assert.deepEqual(
    many.map((h) => h.target),
    ["claude-code", "cursor", "opencode"],
    "SKILLS_SUBDIR order, nested .config/opencode included",
  );
});

// ── 2.2: install without --target follows discovery; --target overrides ─────

test("install: unique discovered harness is used without --target", async () => {
  const market = await startMarket();
  const { home, env } = sandbox([".claude"]);
  try {
    const r = await run(["install", "demo-pack", "--base", market.base], env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /自动发现 harness：claude-code/, "the discovered target is named");
    assert.ok(fs.existsSync(path.join(home, ".claude", "skills", "demo-skill", "SKILL.md")), "skill landed in the discovered dotdir");
    const recs = JSON.parse(fs.readFileSync(path.join(home, ".facet", "installed.json"), "utf8"));
    assert.equal(recs.installs[0].target, "claude-code", "install record follows the discovery");
  } finally {
    await market.close();
  }
});

test("install: multiple discovered harnesses are listed and require --target", async () => {
  const market = await startMarket();
  const { home, env } = sandbox([".claude", ".cursor"]);
  try {
    const r = await run(["install", "demo-pack", "--base", market.base], env);
    assert.notEqual(r.code, 0, "no guess among several harnesses");
    assert.match(r.stderr, /本机发现多个 harness/);
    assert.match(r.stderr, /claude-code/);
    assert.match(r.stderr, /cursor/);
    assert.match(r.stderr, /--target/);
    assert.equal(fs.existsSync(path.join(home, ".claude", "skills", "demo-skill")), false, "nothing installed anywhere");
    assert.equal(fs.existsSync(path.join(home, ".cursor", "skills", "demo-skill")), false);

    // --target overrides discovery entirely.
    const forced = await run(["install", "demo-pack", "--base", market.base, "--target", "cursor"], env);
    assert.equal(forced.code, 0, forced.stderr);
    assert.equal(forced.stdout.includes("自动发现"), false, "explicit target skips discovery");
    assert.ok(fs.existsSync(path.join(home, ".cursor", "skills", "demo-skill", "SKILL.md")));
    assert.equal(fs.existsSync(path.join(home, ".claude", "skills", "demo-skill")), false, "the other harness is untouched");
  } finally {
    await market.close();
  }
});

test("install: zero discovered harnesses falls back to claude-code and says so", async () => {
  const market = await startMarket();
  const { home, env } = sandbox();
  try {
    const r = await run(["install", "demo-pack", "--base", market.base], env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /未发现已装的 harness/);
    assert.match(r.stdout, /默认 claude-code/);
    assert.ok(fs.existsSync(path.join(home, ".claude", "skills", "demo-skill", "SKILL.md")));
  } finally {
    await market.close();
  }
});

// ── stub marketplace (same shape the CLI fetches) ─────────────────────────

const PACK = {
  id: "demo-pack",
  name: "示例包",
  version: "1",
  manifest: { skills: [{ name: "demo-skill", description: "示例技能" }] },
};

function startMarket() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (code, body) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === `/api/packs/${PACK.id}`) return send(200, PACK);
    const m = url.pathname.match(new RegExp(`^/api/packs/${PACK.id}/versions/${PACK.version}/skills/(.+)\\.md$`));
    if (m) {
      res.writeHead(200, { "content-type": "text/markdown" });
      return res.end(`# ${decodeURIComponent(m[1])}\n\n示例技能正文。\n`);
    }
    send(404, { error: "no route" });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
