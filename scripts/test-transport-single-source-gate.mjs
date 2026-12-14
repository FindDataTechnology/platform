#!/usr/bin/env node
// Red/green proof for scripts/check-transport-single-source.mjs (task 8.1).
// A gate that never fires is not a gate — assert both sides, then the real tree.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { scanTransportSingleSource } from "./check-transport-single-source.mjs";

function fixture(files) {
  const root = mkdtempSync(path.join(tmpdir(), "transport-gate-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, body);
  }
  return root;
}

test("a rogue EventSource outside the transport is flagged (red proof)", () => {
  const root = fixture({
    "pages/Rogue.tsx": "const es = new EventSource('/api/x/events');\n",
  });
  try {
    const bad = scanTransportSingleSource(root);
    assert.equal(bad.length, 1);
    assert.equal(bad[0].rule, "direct-eventsource");
    assert.match(bad[0].file, /Rogue\.tsx$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a rogue getReader() stream parser is flagged (red proof)", () => {
  const root = fixture({
    "lib/rogue-stream.ts": "const reader = res.body?.getReader();\n",
  });
  try {
    const bad = scanTransportSingleSource(root);
    assert.equal(bad.length, 1);
    assert.equal(bad[0].rule, "raw-stream-reader");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a rogue raw A2A message/stream call is flagged (red proof)", () => {
  const root = fixture({
    "lib/rogue-a2a.ts": 'fetch(url, { body: JSON.stringify({ method: "message/stream" }) });\n',
  });
  try {
    const bad = scanTransportSingleSource(root);
    assert.equal(bad.length, 1);
    assert.equal(bad[0].rule, "raw-a2a-stream");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the zhiyu pages are no longer exempt: a construction there is flagged (5.3)", () => {
  const root = fixture({
    "pages/ZhiyuRoomPage.tsx": "eventSource: (url) => new EventSource(url),\n",
    "pages/ZhiyuEmbedPage.tsx": "eventSource: (url) => new EventSource(url),\n",
  });
  try {
    const bad = scanTransportSingleSource(root);
    assert.equal(bad.length, 2, "the allowlist shrink must reach both pages");
    assert.ok(bad.every((v) => v.rule === "direct-eventsource"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the transport module and the allowlisted debt sites pass (green)", () => {
  const root = fixture({
    "lib/zhiyu-room-transport.ts": "stream = (opts.eventSource ?? defaultEventSource)(url);\n",
    "lib/team-a2a.ts": "const reader = res.body?.getReader();\nconst m = 'message/stream';\n",
    "pages/ZhiyuRoomPage.tsx": "const t = createEventSourceTransport({ roomId, request });\n",
    "pages/ZhiyuEmbedPage.tsx": "const t = createEventSourceTransport({ roomId, request });\n",
    "pages/ChatPage.tsx": 'import { createEventSourceTransport } from "@/lib/zhiyu-room-transport";\n',
  });
  try {
    assert.deepEqual(scanTransportSingleSource(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the real web/src tree has one transport source", () => {
  assert.deepEqual(scanTransportSingleSource(), []);
});
