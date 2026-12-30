import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FLEET_CONFIG_SCHEMA,
  controllerEnv,
  fleetConfigTemplate,
  loadFleetConfig,
  nodeEnv,
  normalizeFleetConfig,
  redactUrl,
  resolveFleetConfigPath,
} from "../lib/fleet-config.js";

test("fleet config: template is valid and relative paths resolve against config dir", () => {
  const raw = fleetConfigTemplate();
  raw.controller.repo = "./central";
  raw.controller.packsDir = "../packs";
  raw.node.projects = { facet: "ws/facet", fdwire: "C:\\facet\\ws\\fd-wire" };
  const normalized = normalizeFleetConfig(raw, { baseDir: "/srv/fleet" });
  assert.equal(normalized.schema, FLEET_CONFIG_SCHEMA);
  assert.equal(normalized.controller.repo, "/srv/fleet/central");
  assert.equal(normalized.controller.packsDir, "/srv/packs");
  assert.equal(normalized.node.projects.facet, "/srv/fleet/ws/facet");
  assert.equal(normalized.node.projects.fdwire, "C:\\facet\\ws\\fd-wire");
  assert.equal(normalized.controller.pollMs, 15_000);
  assert.equal(normalized.node.intervalMs, 30_000);
});

test("fleet config: env mappings use the existing FACET_* keys", () => {
  const raw = {
    schema: FLEET_CONFIG_SCHEMA,
    controller: {
      goalUrl: "postgres://u:pw@127.0.0.1:5432/facet",
      workUrl: "postgres://u:pw@127.0.0.1:5432/facet_work?schema=fleet",
      space: "tide",
      gitDelivery: { remote: "http://127.0.0.1:19418/fleet.git", required: true, branchPrefix: "facet-work/", baseRef: "main" },
    },
    node: {
      workUrl: "postgres://u:pw@10.0.0.2:5432/facet_work?schema=fleet",
      node: "win-1",
      space: "tide",
      capabilities: ["windows", "doubao-cdp", "windows"],
      projects: { facet: "C:\\facet\\ws\\facet" },
      acpSpec: { command: "node", args: ["bridge.mjs"], harness: "doubao-cdp" },
      intervalMs: 12_345,
      tickTtlMs: 60_000,
      taskTtlMs: 900_000,
      gitDelivery: { enabled: true, remote: "http://10.0.0.2:19418/fleet.git", baseRef: "main", branchPrefix: "facet-work/", reset: false, timeoutMs: 30_000 },
    },
  };
  const config = normalizeFleetConfig(raw, { baseDir: "/cfg" });
  const cEnv = controllerEnv(config, { EXISTING: "keep" });
  assert.equal(cEnv.EXISTING, "keep");
  assert.equal(cEnv.FACET_GOAL_DATABASE_URL, "postgres://u:pw@127.0.0.1:5432/facet");
  assert.equal(cEnv.FACET_WORK_STORE_URL, "postgres://u:pw@127.0.0.1:5432/facet_work?schema=fleet");
  assert.equal(cEnv.FACET_GOAL_DELIVERY_REMOTE, "http://127.0.0.1:19418/fleet.git");
  assert.equal(cEnv.FACET_GOAL_DELIVERY_REQUIRED, "1");
  assert.equal(cEnv.FACET_WORK_GIT_BRANCH_PREFIX, "facet-work/");
  assert.equal(cEnv.FACET_WORK_GIT_BASE_REF, "main");

  const nEnv = nodeEnv(config, { EXISTING: "keep" });
  assert.equal(nEnv.EXISTING, "keep");
  assert.equal(nEnv.FACET_WORK_NODE, "win-1");
  assert.equal(nEnv.FACET_WORK_STORE_URL, "postgres://u:pw@10.0.0.2:5432/facet_work?schema=fleet");
  assert.equal(nEnv.FACET_WORK_CAPABILITIES, "windows,doubao-cdp");
  assert.deepEqual(JSON.parse(nEnv.FACET_WORK_PROJECTS), { facet: "C:\\facet\\ws\\facet" });
  assert.deepEqual(JSON.parse(nEnv.FACET_WORK_ACP_SPEC), { command: "node", args: ["bridge.mjs"], harness: "doubao-cdp" });
  assert.equal(nEnv.FACET_WORK_TICK_MS, "12345");
  assert.equal(nEnv.FACET_WORK_GIT_DELIVERY, "1");
  assert.equal(nEnv.FACET_WORK_GIT_RESET, "0");
  assert.equal(nEnv.FACET_WORK_GIT_TIMEOUT_MS, "30000");
});

test("fleet config: invalid schema, number and object shapes fail closed with field details", () => {
  assert.throws(
    () => normalizeFleetConfig({ schema: "wrong/1", controller: {} }, { baseDir: "/tmp" }),
    (err) => err?.code === "FLEET_CONFIG_INVALID" && err.details?.field === "schema",
  );
  assert.throws(
    () => normalizeFleetConfig({ schema: FLEET_CONFIG_SCHEMA, controller: { pollMs: 0 } }, { baseDir: "/tmp" }),
    (err) => err?.code === "FLEET_CONFIG_INVALID" && err.details?.field === "controller.pollMs",
  );
  assert.throws(
    () => normalizeFleetConfig({ schema: FLEET_CONFIG_SCHEMA, node: { projects: { facet: "" } } }, { baseDir: "/tmp" }),
    (err) => err?.code === "FLEET_CONFIG_INVALID" && String(err.details?.field).startsWith("node.projects."),
  );
  assert.throws(
    () => normalizeFleetConfig({ schema: FLEET_CONFIG_SCHEMA, node: { capabilities: "windows" } }, { baseDir: "/tmp" }),
    (err) => err?.code === "FLEET_CONFIG_INVALID" && err.details?.field === "node.capabilities",
  );
  assert.throws(
    () => normalizeFleetConfig({ schema: FLEET_CONFIG_SCHEMA }, { baseDir: "/tmp" }),
    (err) => err?.code === "FLEET_CONFIG_INVALID",
  );
});

test("fleet config: path resolution, load errors and URL redaction", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-cfg-"));
  try {
    assert.equal(resolveFleetConfigPath({ flags: { config: "./x.json" } }).endsWith(path.join("x.json")), true);
    assert.equal(
      resolveFleetConfigPath({ flags: {}, env: { FACET_FLEET_CONFIG: "/tmp/a.json" } }),
      "/tmp/a.json",
    );
    assert.equal(
      resolveFleetConfigPath({ flags: {}, env: { FACET_ROOT: "/tmp/facet-root" } }),
      path.join("/tmp/facet-root", "fleet.json"),
    );
    const missing = path.join(tmp, "missing.json");
    assert.throws(
      () => loadFleetConfig({ file: missing, env: {} }),
      (err) => err?.code === "FLEET_CONFIG_NOT_FOUND" && err.details?.file === missing,
    );
    const bad = path.join(tmp, "bad.json");
    fs.writeFileSync(bad, "{not json");
    assert.throws(
      () => loadFleetConfig({ file: bad, env: {} }),
      (err) => err?.code === "FLEET_CONFIG_INVALID",
    );
    assert.equal(redactUrl("postgres://user:secret@127.0.0.1:5432/db?schema=fleet"), "postgres://user:***@127.0.0.1:5432/db?schema=fleet");
    assert.equal(redactUrl("http://host/repo.git"), "http://host/repo.git");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});