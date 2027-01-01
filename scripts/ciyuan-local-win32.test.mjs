import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ensureWindowsEnvFile,
  ensureWindowsRedis,
  findWindowsSettingsPath,
  installWindowsLogonTask,
  mintReadonlyAdminKey,
  provisionPostgres,
  readEnvFile,
  readWindowsSettings,
  resolveWindowsBinaries,
  runWindowsDeploy,
  windowsPaths,
  windowsPreflight,
  writeWindowsFacetSettings,
} from "./ciyuan-local-win32.mjs";
import { mergeMcpConfig, parseArgs, runLocalDeploy } from "./ciyuan-local-deploy.mjs";

function tmpDir(prefix = "ciyuan-win32-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function touch(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "MZ-test");
  return file;
}

function makeResources(root) {
  const sub2apiExe = touch(path.join(root, "resources", "ciyuan", "win32-x64", "sub2api.exe"));
  const redisExe = touch(path.join(root, "resources", "ciyuan", "win32-x64", "redis", "redis-server.exe"));
  const pricingFile = touch(path.join(root, "resources", "ciyuan", "win32-x64", "model_pricing.json"));
  return { sub2apiExe, redisExe, pricingFile };
}

function fakePgModule() {
  const calls = [];
  const client = {
    async connect() {},
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("pg_roles WHERE rolname = $1")) return { rowCount: 0, rows: [] };
      if (sql.includes("pg_database WHERE datname = $1")) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    },
    async end() {},
  };
  return {
    calls,
    module: { Client: class { constructor(opts) { this.opts = opts; } connect() { return client.connect(); } query(sql, params) { return client.query(sql, params); } end() { return client.end(); } } },
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body); },
    async json() { return body; },
  };
}

function fakeMintFetch() {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || "GET", headers: opts.headers || {}, body: opts.body });
    if (String(url).endsWith("/api/v1/auth/login")) return jsonResponse({ data: { access_token: "tok-123" } });
    if (String(url).endsWith("/api/v1/admin/compliance/accept")) return jsonResponse({ data: { accepted: true } });
    if (String(url).endsWith("/api/v1/admin/settings/admin-api-keys")) return jsonResponse({ data: { key: "sk-ro-secret" } });
    if (String(url).endsWith("/health")) return jsonResponse({ status: "ok" });
    if (String(url).endsWith("/api/infra/ciyuan/summary")) {
      return jsonResponse({ layer: { status: "ok", details: { doctor: { status: "ok", summary: { total: 8, pass: 8 }, actions: [] } } } });
    }
    return jsonResponse({}, 404);
  };
  fn.calls = calls;
  return fn;
}

test("resolveWindowsBinaries prefers explicit, then bundled resources, then PATH", () => {
  const tmp = tmpDir();
  try {
    const { sub2apiExe, redisExe, pricingFile } = makeResources(tmp);
    const stateDir = path.join(tmp, "state");
    const found = resolveWindowsBinaries({ rootDir: tmp, stateDir, env: {}, opts: {}, runFn: () => ({ status: 1, stdout: "" }) });
    assert.equal(found.sub2apiExe, sub2apiExe);
    assert.equal(found.redisExe, redisExe);
    assert.equal(found.pricingFile, pricingFile);

    const repoPricing = touch(path.join(tmp, "sub2api", "backend", "resources", "model-pricing", "model_prices_and_context_window.json"));
    const viaRepoPricing = resolveWindowsBinaries({
      rootDir: path.join(tmp, "sub2api"),
      stateDir: path.join(tmp, "state-repo"),
      env: {},
      opts: { sub2apiExe, redisServer: redisExe },
      runFn: () => ({ status: 1, stdout: "" }),
    });
    assert.equal(viaRepoPricing.pricingFile, repoPricing);
    const explicitPricing = touch(path.join(tmp, "custom", "model_pricing.json"));
    const viaPricingOpt = resolveWindowsBinaries({ rootDir: tmp, stateDir, env: {}, opts: { pricingFile: explicitPricing }, runFn: () => ({ status: 1, stdout: "" }) });
    assert.equal(viaPricingOpt.pricingFile, explicitPricing);

    const explicitExe = touch(path.join(tmp, "custom", "sub2api.exe"));
    const explicitRedis = touch(path.join(tmp, "custom", "redis-server.exe"));
    const viaOpts = resolveWindowsBinaries({
      rootDir: tmp,
      stateDir,
      env: {},
      opts: { sub2apiExe: explicitExe, redisServer: explicitRedis },
      runFn: () => ({ status: 1, stdout: "" }),
    });
    assert.equal(viaOpts.sub2apiExe, explicitExe);
    assert.equal(viaOpts.redisExe, explicitRedis);

    const fromPathRedis = touch(path.join(tmp, "pathbin", "redis-server.exe"));
    const viaPath = resolveWindowsBinaries({
      rootDir: path.join(tmp, "empty"),
      stateDir,
      env: {},
      opts: {},
      runFn: (cmd) => (cmd === "where" ? { status: 0, stdout: `${fromPathRedis}\n` } : { status: 1, stdout: "" }),
    });
    assert.equal(viaPath.redisExe, fromPathRedis);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("windowsPreflight requires bundled binaries and shared PostgreSQL admin URL", () => {
  const tmp = tmpDir();
  try {
    const stateDir = path.join(tmp, "state");
    const bad = windowsPreflight({ opts: {}, env: {}, rootDir: tmp, stateDir, runFn: () => ({ status: 1, stdout: "" }) });
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.missing.map((m) => m.command).sort(), ["postgresql", "redis-server.exe", "sub2api.exe"]);

    makeResources(tmp);
    const ok = windowsPreflight({
      opts: {},
      env: { PLATFORM_PG_URI: "postgresql://platform:pw@127.0.0.1:5432/platform" },
      rootDir: tmp,
      stateDir,
      runFn: () => ({ status: 1, stdout: "" }),
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.missing.length, 0);
    assert.equal(ok.repo.willClone, false);
    assert.match(ok.pgAdminUrl, /5432\/platform/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("ensureWindowsEnvFile creates secrets once and keeps existing values", () => {
  const tmp = tmpDir();
  try {
    const stateDir = path.join(tmp, "state");
    const first = ensureWindowsEnvFile({ stateDir, env: {} });
    const env1 = readEnvFile(first.paths.envFile);
    assert.ok(env1.CIYUAN_LOCAL_DB_PASSWORD.length >= 32);
    assert.ok(env1.CIYUAN_LOCAL_REDIS_PASSWORD.length >= 32);
    assert.ok(env1.CIYUAN_LOCAL_JWT_SECRET.length >= 48);
    assert.equal(env1.SUB2API_ADMIN_KEY, "");
    const saved = env1.CIYUAN_LOCAL_DB_PASSWORD;
    const second = ensureWindowsEnvFile({ stateDir, env: {} });
    const env2 = readEnvFile(second.paths.envFile);
    assert.equal(env2.CIYUAN_LOCAL_DB_PASSWORD, saved);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("ensureWindowsRedis starts redis-server.exe with isolated port and auth", async () => {
  const tmp = tmpDir();
  try {
    const paths = windowsPaths({ stateDir: path.join(tmp, "state") });
    fs.mkdirSync(paths.redisDir, { recursive: true });
    let pings = 0;
    let spawned = null;
    const res = await ensureWindowsRedis({
      redisExe: "redis-server.exe",
      paths,
      port: "6390",
      password: "redis-secret",
      pingFn: async () => {
        pings += 1;
        return pings > 1;
      },
      spawnFn: (file, args, opts) => {
        spawned = { file, args, opts };
        return 4321;
      },
      waitMs: 2000,
    });
    assert.equal(res.started, true);
    assert.equal(res.pid, 4321);
    assert.equal(spawned.file, "redis-server.exe");
    assert.ok(spawned.args.includes("--requirepass"));
    assert.ok(spawned.args.includes("redis-secret"));
    assert.ok(spawned.args.includes("127.0.0.1"));
    assert.equal(spawned.args[spawned.args.indexOf("--port") + 1], "6390");
    assert.equal(fs.readFileSync(paths.redisPid, "utf8"), "4321");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("provisionPostgres reuses 5432 instance by creating/altering role and database", async () => {
  const fake = fakePgModule();
  const res = await provisionPostgres({
    adminUrl: "postgresql://postgres:pw@127.0.0.1:5432/postgres",
    password: "new-secret",
    pgModule: fake.module,
  });
  assert.equal(res.createdRole, true);
  assert.equal(res.createdDb, true);
  assert.equal(res.role, "ciyuan");
  assert.equal(res.dbName, "ciyuan_local");
  assert.equal(res.adminUrl.includes("***"), true);
  const sqls = fake.calls.map((c) => c.sql);
  assert.ok(sqls.some((s) => s.includes('CREATE ROLE "ciyuan" LOGIN PASSWORD \'new-secret\'')));
  assert.ok(sqls.some((s) => s.includes('CREATE DATABASE "ciyuan_local" OWNER "ciyuan"')));
});

test("mintReadonlyAdminKey logs in, accepts compliance and creates scoped read-only key", async () => {
  const fetchImpl = fakeMintFetch();
  const key = await mintReadonlyAdminKey({
    baseUrl: "http://127.0.0.1:32080",
    email: "admin@ciyuan.local",
    password: "pw",
    fetchImpl,
  });
  assert.equal(key, "sk-ro-secret");
  const authCall = fetchImpl.calls.find((c) => c.url.endsWith("/api/v1/admin/compliance/accept"));
  assert.equal(authCall.headers.authorization, "Bearer tok-123");
  const keyCall = fetchImpl.calls.find((c) => c.url.endsWith("/api/v1/admin/settings/admin-api-keys"));
  const body = JSON.parse(keyCall.body);
  assert.equal(body.policy.full_access, false);
  assert.deepEqual(body.policy.global_permissions, ["dashboard.read", "groups.read", "ops.read"]);
  assert.equal(body.policy.rules[0].all_groups, true);
  assert.equal(body.policy.rules[0].include_ungrouped, true);
});

test("findWindowsSettingsPath and writeWindowsFacetSettings merge keys with backup", () => {
  const tmp = tmpDir();
  try {
    const appData = path.join(tmp, "AppData", "Roaming");
    const settingsDir = path.join(appData, "FACET");
    fs.mkdirSync(settingsDir, { recursive: true });
    const settingsPath = path.join(settingsDir, "settings.json");
    fs.writeFileSync(settingsPath, JSON.stringify({ DESKTOP_SERVER_PORT: "47600", LLM_API_KEY: "keep-me", PLATFORM_PG_URI: "postgresql://u:p@127.0.0.1:5432/platform" }));
    const found = findWindowsSettingsPath({ env: { APPDATA: appData }, homeDir: tmp });
    assert.equal(found, settingsPath);
    const info = readWindowsSettings({ env: { APPDATA: appData }, homeDir: tmp });
    assert.equal(info.doc.PLATFORM_PG_URI, "postgresql://u:p@127.0.0.1:5432/platform");
    const res = writeWindowsFacetSettings({
      settingsPath,
      values: {
        FACET_CIYUAN_URL: "http://127.0.0.1:32080",
        FACET_CIYUAN_WORKBENCH_URL: "http://127.0.0.1:32080",
        SUB2API_BASE_URL: "http://127.0.0.1:32080",
        SUB2API_ADMIN_KEY: "sk-ro-secret",
      },
    });
    assert.equal(res.updated, true);
    assert.ok(fs.existsSync(`${settingsPath}.pre-ciyuan-deploy.bak`));
    const doc = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(doc.LLM_API_KEY, "keep-me");
    assert.equal(doc.DESKTOP_SERVER_PORT, "47600");
    assert.equal(doc.SUB2API_BASE_URL, "http://127.0.0.1:32080");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("installWindowsLogonTask writes current-user schtasks command", () => {
  const tmp = tmpDir();
  try {
    const stateDir = path.join(tmp, "state");
    const calls = [];
    const res = installWindowsLogonTask({
      stateDir,
      rootDir: tmp,
      scriptPath: path.join(tmp, "scripts", "ciyuan-local-deploy.mjs"),
      runFn: (cmd, args) => {
        calls.push({ cmd, args });
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    assert.equal(res.installed, true);
    assert.equal(res.taskName, "cloud.finddata.ciyuan-local");
    const cmdText = fs.readFileSync(path.join(stateDir, "run-ciyuan.cmd"), "utf8");
    assert.match(cmdText, /--serve/);
    assert.match(cmdText, /--state-dir/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, "schtasks");
    assert.ok(calls[0].args.includes("ONLOGON"));
    assert.ok(calls[0].args.includes("cloud.finddata.ciyuan-local"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("runWindowsDeploy --check plans Windows-native deploy without touching PG or spawning", async () => {
  const tmp = tmpDir();
  try {
    const stateDir = path.join(tmp, "state");
    makeResources(tmp);
    const args = parseArgs(["--check", "--state-dir", stateDir], { PLATFORM_PG_URI: "postgresql://postgres:pw@127.0.0.1:5432/postgres" });
    let spawned = 0;
    const result = await runLocalDeploy({
      args,
      env: { PLATFORM_PG_URI: "postgresql://postgres:pw@127.0.0.1:5432/postgres" },
      platform: "win32",
      rootDir: tmp,
      homeDir: path.join(tmp, "home"),
      runFn: (cmd) => (cmd === "where" ? { status: 1, stdout: "" } : { status: 0, stdout: "" }),
      deps: {
        spawnFn: () => {
          spawned += 1;
          return 1;
        },
        pgModule: {},
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.phase, "check");
    assert.equal(result.platform, "win32");
    assert.equal(result.plan.steps[0], "windows-native");
    assert.equal(spawned, 0);
    assert.match(result.pg.adminUrl, /5432\/postgres/);
    assert.equal(result.pg.reusedInstance, "127.0.0.1:5432");
    assert.equal(fs.existsSync(stateDir), false, "--check must stay read-only");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("runWindowsDeploy runs native flow: PG reuse, Redis, key mint, settings wiring, schtasks and verify", async () => {
  const tmp = tmpDir();
  try {
    const stateDir = path.join(tmp, "state");
    const homeDir = path.join(tmp, "home");
    const appData = path.join(homeDir, "AppData", "Roaming");
    const settingsPath = path.join(appData, "FACET", "settings.json");
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify({ DESKTOP_SERVER_PORT: "47600", LLM_API_KEY: "keep-me" }));
    const resources = makeResources(tmp);
    const pg = fakePgModule();
    const mintFetch = fakeMintFetch();
    let serverSpawned = false;
    const fetchImpl = async (url, opts) => {
      if (String(url).endsWith("/health") && !serverSpawned) return jsonResponse({}, 404);
      return mintFetch(url, opts);
    };
    const spawns = [];
    const taskCalls = [];
    const killCalls = [];
    const args = parseArgs([
      "--state-dir", stateDir,
      "--port", "32080",
      "--facet-url", "http://127.0.0.1:47600",
    ], { PLATFORM_PG_URI: "postgresql://postgres:pw@127.0.0.1:5432/postgres" });
    const result = await runWindowsDeploy({
      opts: args,
      env: { PLATFORM_PG_URI: "postgresql://postgres:pw@127.0.0.1:5432/postgres" },
      rootDir: tmp,
      homeDir,
      runFn: (cmd, argv) => {
        if (cmd === "schtasks") taskCalls.push(argv);
        if (cmd === "taskkill") killCalls.push(argv);
        return { status: 0, stdout: "", stderr: "" };
      },
      fetchImpl,
      deps: {
        pgModule: pg.module,
        spawnFn: (file, argv, opts) => {
          spawns.push({ file, argv, opts });
          if (file === resources.sub2apiExe) serverSpawned = true;
          return 7000 + spawns.length;
        },
        redisPingFn: (() => {
          let n = 0;
          return async () => {
            n += 1;
            return n > 1;
          };
        })(),
        healthWaitMs: 2000,
        redisWaitMs: 2000,
        mergeMcpConfig,
        verifyLocalDeploy: async () => ({
          local: { ok: true, status: 200 },
          facet: { ok: true, skipped: false, status: 200, summary: { total: 8, pass: 8 } },
        }),
      },
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.phase, "done");
    assert.equal(result.platform, "win32");
    assert.equal(result.postgres.createdRole, true);
    assert.equal(result.postgres.createdDb, true);
    assert.equal(result.redis.started, true);
    assert.equal(result.service.installed, true);
    assert.equal(result.wire.mcpUpdated, true);
    assert.equal(result.wire.settingsUpdated, true);
    assert.equal(result.wire.settingsPath, settingsPath);
    assert.equal(spawns.length, 2); // redis + sub2api.exe
    assert.equal(spawns[0].file, resources.redisExe);
    assert.equal(spawns[1].file, resources.sub2apiExe);
    assert.equal(spawns[1].opts.env.DATABASE_HOST, "127.0.0.1");
    assert.equal(spawns[1].opts.env.DATABASE_PORT, "5432");
    assert.equal(spawns[1].opts.env.DATABASE_USER, "ciyuan");
    assert.equal(spawns[1].opts.env.DATABASE_DBNAME, "ciyuan_local");
    assert.equal(spawns[1].opts.env.REDIS_PORT, "6390");
    assert.equal(taskCalls.length, 2);
    assert.ok(taskCalls[0].includes("/Create"));
    assert.deepEqual(taskCalls[1], ["/Run", "/TN", "cloud.finddata.ciyuan-local"]);
    assert.equal(result.service.started, true);
    assert.equal(result.service.handoff, true);
    assert.ok(killCalls.length >= 2, "direct spawns should be stopped before task handoff");
    const doc = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(doc.LLM_API_KEY, "keep-me");
    assert.equal(doc.FACET_CIYUAN_URL, "http://127.0.0.1:32080");
    assert.equal(doc.FACET_CIYUAN_WORKBENCH_URL, "http://127.0.0.1:32080");
    assert.equal(doc.SUB2API_BASE_URL, "http://127.0.0.1:32080");
    assert.equal(doc.SUB2API_ADMIN_KEY, "sk-ro-secret");
    assert.equal(doc.FACET_BROKER_URL, "http://127.0.0.1:47600");
    const stateEnv = readEnvFile(path.join(stateDir, ".env"));
    assert.equal(stateEnv.SUB2API_ADMIN_KEY, "sk-ro-secret");
    const ps1 = fs.readFileSync(path.join(stateDir, "facet-env.ps1"), "utf8");
    assert.match(ps1, /\$env:FACET_CIYUAN_URL = "http:\/\/127\.0\.0\.1:32080"/);
    const meta = JSON.parse(fs.readFileSync(path.join(stateDir, "deploy.json"), "utf8"));
    assert.equal(meta.platform, "win32");
    assert.equal(meta.mode, "native");
    assert.equal(meta.noDocker, true);
    assert.equal(meta.sub2apiExe, resources.sub2apiExe);
    assert.equal(meta.redisExe, resources.redisExe);
    assert.equal(meta.service.kind, "schtasks");
    assert.equal(meta.service.label, "cloud.finddata.ciyuan-local");
    assert.equal(meta.baseUrl, "http://127.0.0.1:32080");
    assert.equal(JSON.stringify(meta).includes("sk-ro-secret"), false);
    assert.equal(JSON.stringify(meta).includes("CIYUAN_LOCAL_DB_PASSWORD"), false);
    assert.equal(spawns[1].opts.env.SETUP_MIGRATION_TIMEOUT_SECONDS, "600");
    assert.equal(spawns[1].opts.env.AUTO_SETUP, "true");
    assert.equal(spawns[1].opts.env.PRICING_DATA_DIR, path.join(stateDir, "data"));
    assert.equal(fs.existsSync(path.join(stateDir, "data", "model_pricing.json")), true);
    assert.equal(result.pricing.copied, true);
    assert.equal(meta.pricingFile, path.join(stateDir, "data", "model_pricing.json"));
    assert.equal(JSON.stringify(result).includes("sk-ro-secret"), false);
    const mcp = JSON.parse(fs.readFileSync(path.join(homeDir, ".facet", "mcp.json"), "utf8"));
    assert.equal(mcp.mcpServers["ciyuan-admin"].command, "node");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("runWindowsDeploy returns preflight failure with actionable hints", async () => {
  const tmp = tmpDir();
  try {
    const result = await runWindowsDeploy({
      opts: parseArgs(["--state-dir", path.join(tmp, "state")], {}),
      env: {},
      rootDir: tmp,
      homeDir: path.join(tmp, "home"),
      runFn: () => ({ status: 1, stdout: "", stderr: "" }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.phase, "preflight");
    assert.equal(result.exitCode, 3);
    assert.ok(result.missing.some((m) => m.command === "sub2api.exe"));
    assert.ok(result.missing.some((m) => m.command === "redis-server.exe"));
    assert.ok(result.missing.some((m) => m.command === "postgresql"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});