// openspec: shared-agent-workspace D5 — cell lifecycle MUST release the claim, or
// a dead/undeployed cell holds a unit forever (the shared-disk's worst failure).
//
// Drives the real ChildManager spawn + stop paths against a real
// fd-workspace-service over HTTP (no module mocking), then asserts the spec
// OUTCOME: after the cell dies, the unit is immediately claimable again.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const PY = process.env.FD_WS_PYTHON || "python3";
const haveService =
  spawnSync(PY, ["-c", "import fd_workspace_mcp.service"], { stdio: "ignore" }).status === 0;

const PORT = 15971;
const BASE = `http://127.0.0.1:${PORT}`;

async function waitHealthy() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/healthz`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("service did not come up");
}

async function claimRemote(unit, holder) {
  const r = await fetch(`${BASE}/v1/claim/${unit}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ holder }),
  });
  return r.status; // 200 acquired / 409 held
}

await test("D5: cell stop releases its shared-workspace claim (unit frees for others)", { skip: !haveService && "fd_workspace_mcp not importable" }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "fdws-d5-"));
  mkdirSync(root, { recursive: true });
  // Start the real service on this root (env-addressed, as the runner reads it).
  const svc = spawn(PY, ["-m", "fd_workspace_mcp.service", "--listen", `127.0.0.1:${PORT}`, "--single", root], {
    stdio: "ignore",
  });
  process.env.WORKSPACE_SERVICE_URL = BASE;
  try {
    await waitHealthy();

    // A second, independent client claims "u" first, so the cell's own acquire
    // must FAIL (unit held) — then we free u and let the cell claim it, then we
    // stop the cell and assert u is claimable again BY THE SAME caller.
    // Simpler and still the real proof: the cell acquires u, we verify u held,
    // we stop the cell, we verify u free.
    const { ChildManager } = await import("../manager.js");
    const entry = {
      path: "/packs/p/analyst",
      name: "分析师",
      metadata: {
        packId: "p",
        agentId: "analyst",
        workspace: { enabled: true, shared: { root, tenant: "t1", unit: "u-d5" } },
      },
    };
    // The runner claims the unit DERIVED FROM THE DISK ROOT, not the label a
    // descriptor happens to carry (claimUnitFromDescriptor is the single
    // decision point). Probing the descriptor's literal "u-d5" therefore looked
    // at a unit nobody held; the outsider must probe the derived key.
    const { deriveSharedWorkspaceUnit } = await import("../../lib/agent-serving.js");
    const unit = deriveSharedWorkspaceUnit(root);
    const log = { log() {}, warn() {}, error() {} };
    const manager = new ChildManager({
      config: { homeRoot: mkdtempSync(path.join(tmpdir(), "fdws-home-")), cwd: "/srv/app", maxChildren: 4, turnTimeoutMs: 180_000 },
      registryClient: {},
      clientFactory: () => (_inner) => ({
        start() {}, drainAndStop: () => Promise.resolve(),
        initialize: async () => ({ serverInfo: { name: "stub", version: "0" } }),
        subscribe: () => ({ next: () => new Promise(() => {}) }), stop() {},
        ready: true, activeTurns: 0, agentActiveTurns: () => 0,
      }),
      log,
    });
    await manager.acquire(entry);
    // The cell should now hold the unit.
    assert.equal(await claimRemote(unit, "outsider"), 409, "cell holds the derived unit after spawn");
    // D5 3.3: seed a file into the shared disk, then prove release (below) does
    // NOT touch data — release撤锁, never deletes the disk.
    const { writeFileSync, readFileSync } = await import("node:fs");
    writeFileSync(path.join(root, "kept.txt"), "data-must-survive");

    // Lifecycle: shutdown drains every child — must release the claim.
    await manager.stopAll();
    // Give the async release a tick to land.
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await claimRemote(unit, "outsider"), 200, "after the cell stopped, the derived unit is claimable again");
    // D5 3.3: data survives the claim release byte-for-byte.
    assert.equal(readFileSync(path.join(root, "kept.txt"), "utf8"), "data-must-survive", "release撤锁不动数据");
  } finally {
    delete process.env.WORKSPACE_SERVICE_URL;
    svc.kill("SIGKILL");
  }
});
