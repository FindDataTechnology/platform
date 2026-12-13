// Static first-paint warm (openspec: copilot-cold-boot D4).
//
//   node --test scripts/test-static-warm.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { warmStaticAssets } from "../lib/static-warm.js";

test("reads index.html plus the assets it references", async () => {
  const d = await mkdtemp(path.join(tmpdir(), "static-warm-"));
  try {
    await mkdir(path.join(d, "assets"), { recursive: true });
    await writeFile(path.join(d, "assets", "index-a.js"), "x".repeat(100), "utf8");
    await writeFile(path.join(d, "assets", "index-b.css"), "y".repeat(50), "utf8");
    await writeFile(
      path.join(d, "index.html"),
      '<script src="/assets/index-a.js"></script><link href="/assets/index-b.css">',
      "utf8",
    );
    const lines = [];
    const out = await warmStaticAssets(d, { log: (l) => lines.push(l) });
    assert.deepEqual(out, { files: 2, bytes: 150 });
    assert.match(lines.join("\n"), /static-warm/);
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});

test("a missing dist is a log line, not a crash", async () => {
  const lines = [];
  const out = await warmStaticAssets("/nonexistent/dist", { log: (l) => lines.push(l) });
  assert.equal(out, null);
  assert.match(lines.join("\n"), /skipped/);
});
