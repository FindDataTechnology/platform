import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdirSync, utimesSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { orphanHomes } from "../orphan-homes.js";

function harness() {
  const homeRoot = execSync("mktemp -d", { encoding: "utf8" }).trim();
  mkdirSync(path.join(homeRoot, "ws"));
  return { homeRoot, cleanup: () => rmSync(homeRoot, { recursive: true, force: true }) };
}

function touchDir(dir, mtimeMs) {
  mkdirSync(dir, { recursive: true });
  const f = path.join(dir, "f.txt");
  writeFileSync(f, "x".repeat(4096));
  // both after the write: adding a file bumps the dir mtime
  utimesSync(dir, mtimeMs / 1000, mtimeMs / 1000);
  utimesSync(f, mtimeMs / 1000, mtimeMs / 1000);
}

// Bytes must be measured without du, or the test depends on the environment.
const fakeBytes = () => 8192;

test("every non-served directory under homeRoot and ws/ is an orphan", () => {
  const { homeRoot, cleanup } = harness();
  const now = Date.now();
  touchDir(path.join(homeRoot, "agent-a"), now);
  touchDir(path.join(homeRoot, "ws", "agent-b"), now);
  try {
    const orphans = orphanHomes({ homeRoot, servedKeys: ["served"], now, dirBytes: fakeBytes });
    assert.deepEqual(orphans.map((o) => o.key).sort(), ["agent-a", "ws/agent-b"]);
    for (const o of orphans) assert.equal(o.bytes, 8192);
    assert.ok(orphans.every((o) => Math.abs(o.ageDays) < 1e-6));
  } finally {
    cleanup();
  }
});

test("served keys and the retention whitelist protect a home", () => {
  const { homeRoot, cleanup } = harness();
  const now = Date.now();
  touchDir(path.join(homeRoot, "solo-served"), now);
  touchDir(path.join(homeRoot, "solo-retained"), now);
  touchDir(path.join(homeRoot, "ws", "ws-retained"), now);
  try {
    const orphans = orphanHomes({
      homeRoot,
      servedKeys: ["solo-served", "pod-child"],
      retained: ["solo-retained", "ws-retained"],
      now,
      dirBytes: fakeBytes,
    });
    assert.deepEqual(orphans, []);
  } finally {
    cleanup();
  }
});

test("ageDays reflects mtime; stale orphans are distinguishable from fresh ones", () => {
  const { homeRoot, cleanup } = harness();
  const now = Date.now();
  touchDir(path.join(homeRoot, "stale"), now - 30 * 86_400_000);
  touchDir(path.join(homeRoot, "fresh"), now - 60_000);
  try {
    const orphans = orphanHomes({ homeRoot, servedKeys: [], now, dirBytes: fakeBytes });
    const byKey = new Map(orphans.map((o) => [o.key, o]));
    assert.ok(Math.abs(byKey.get("stale").ageDays - 30) < 0.01);
    assert.ok(byKey.get("fresh").ageDays < 0.01);
  } finally {
    cleanup();
  }
});

test("missing homeRoot or ws/ yields no orphans (never throws)", () => {
  const absent = path.join(tmpdir(), "definitely-not-here-" + Date.now());
  assert.deepEqual(orphanHomes({ homeRoot: absent, servedKeys: [], dirBytes: fakeBytes }), []);
  const { homeRoot, cleanup } = harness();
  try {
    rmSync(path.join(homeRoot, "ws"), { recursive: true, force: true }); // no ws/ subdir
    const orphans = orphanHomes({ homeRoot, servedKeys: [], dirBytes: fakeBytes });
    assert.ok(orphans.every((o) => !o.key.startsWith("ws/")));
  } finally {
    cleanup();
  }
});

test("files directly under homeRoot are not homes (only directories count)", () => {
  const { homeRoot, cleanup } = harness();
  writeFileSync(path.join(homeRoot, "README.txt"), "hi");
  try {
    const orphans = orphanHomes({ homeRoot, servedKeys: [], dirBytes: fakeBytes });
    assert.deepEqual(orphans, []);
  } finally {
    cleanup();
  }
});

test("the ws/ namespace root is not itself an orphan home", () => {
  const { homeRoot, cleanup } = harness();
  try {
    const orphans = orphanHomes({ homeRoot, servedKeys: [], dirBytes: fakeBytes });
    assert.ok(orphans.every((o) => o.key !== "ws"));
  } finally {
    cleanup();
  }
});