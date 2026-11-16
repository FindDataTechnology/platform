// Shared attachment contract, as far as this ship branch can see it
// (openspec: zhiyu-room-attachments-and-voice, tasks 5.1 / 5.2).
//   node --test scripts/test-zhiyu-attachment-contract.mjs
//
// SCOPE NOTE: the full contract suite also asserts the no-drift property across
// all four clients. The mini-program and app room pages are NOT on this branch
// (they live in the uncommitted add-zhiyu-mobile-clients work), so that guard
// ships with them, not here. Shipping a guard that cannot see two of the four
// clients would assert less than it claims.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const core = await import("../packages/core/src/zhiyu-attachments.ts");

const att = (over = {}) => ({
  id: "att_1", roomId: "zy_1", rowSeq: 1, name: "a.md", mime: "text/markdown", bytes: 2048,
  status: "ready", extractChars: 10, hasText: true, error: null, purged: false, createdAt: 0, ...over,
});

test("the card model keeps opaque distinct from failed", () => {
  const opaque = core.attachmentCardModel({ status: "opaque", bytes: 1000 });
  const failed = core.attachmentCardModel({ status: "failed", bytes: 1000 });
  assert.notEqual(opaque.tone, "error", "an unreadable type is not an error");
  assert.equal(opaque.tone, "warn");
  assert.equal(opaque.openable, true, "it can still be opened/downloaded");
  assert.equal(opaque.agentReadable, false);
  assert.equal(failed.tone, "error");
  assert.equal(failed.labelKey, "failed");
});

test("every terminal state maps to a distinct, localizable label", () => {
  const seen = new Set();
  for (const status of ["uploading", "ready", "extracting", "opaque", "failed"]) {
    seen.add(core.attachmentCardModel({ status }).labelKey);
  }
  seen.add(core.attachmentCardModel({ purged: true }).labelKey);
  assert.equal(seen.size, 6, "six distinct labels — no two states collapse into one");
});

test("a purged attachment is not openable and not agent-readable", () => {
  const m = core.attachmentCardModel({ status: "ready", purged: true });
  assert.equal(m.openable, false);
  assert.equal(m.agentReadable, false);
  assert.equal(m.labelKey, "expired");
});

test("size labels read like a person wrote them", () => {
  assert.equal(core.formatBytes(512), "512 B");
  assert.equal(core.formatBytes(2048), "2 KB");
  assert.equal(core.formatBytes(3 * 1024 * 1024), "3.0 MB");
});

test("the state machine: pick → upload → settle / fail / cancel", () => {
  let drafts = [];
  const on = (e) => {
    drafts = core.applyAttachmentEvent(drafts, e);
    return drafts;
  };

  on({ kind: "picked", key: "k1", name: "a.md", bytes: 10 });
  assert.equal(drafts[0].state, "uploading");
  assert.equal(core.canSendWithAttachments(drafts), false, "a pending upload blocks the send");

  on({ kind: "uploaded", key: "k1", attachment: att() });
  assert.equal(drafts[0].state, "ready");
  assert.equal(drafts[0].id, "att_1");
  assert.equal(core.canSendWithAttachments(drafts), true);
  assert.equal(core.attachmentPromptRef(drafts), "@att:att_1");

  on({ kind: "settled", attachment: att({ id: "att_1", status: "ready", extractChars: 99 }) });
  assert.equal(drafts[0].state, "ready");

  on({ kind: "picked", key: "k2", name: "b.pdf", bytes: 20 });
  on({ kind: "cancelled", key: "k2" });
  assert.equal(drafts.length, 1, "the cancelled draft is gone");
});

test("failure keeps the draft so the user can retry or remove it", () => {
  let drafts = core.applyAttachmentEvent([], { kind: "picked", key: "k", name: "x.docx", bytes: 1 });
  drafts = core.applyAttachmentEvent(drafts, { kind: "failed", key: "k", error: "nope" });
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].state, "failed");
  assert.equal(drafts[0].error, "nope");
  assert.equal(core.canSendWithAttachments(drafts), true, "a failed file does not wedge the composer forever");
});

test("uploadAttachment never surfaces a cancel as an error", async () => {
  const states = [];
  const ac = new AbortController();
  await core.uploadAttachment({
    file: "blob", name: "a.md", bytes: 1, key: "k", signal: ac.signal, drafts: [],
    upload: async () => {
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    },
    onDraft: (next) => states.push(next.map((d) => d.state)),
  });
  assert.deepEqual(states.at(-1), [], "the cancelled draft is dropped, not marked failed");
});

test("the web surfaces share the SAME composer component", async () => {
  const root = path.resolve(import.meta.dirname, "..");
  for (const rel of ["web/src/pages/ZhiyuEmbedPage.tsx", "web/src/pages/ZhiyuRoomPage.tsx"]) {
    const src = await readFile(path.join(root, rel), "utf8");
    assert.match(src, /<RoomComposer/, `${rel} renders the shared RoomComposer`);
    assert.doesNotMatch(src, /state:\s*"(uploading|ready|opaque|failed)"\s*\|/, `${rel} must not declare its own state union`);
  }
});
