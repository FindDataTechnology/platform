// Sending must not destroy the draft before the server has it (openspec:
// fix-zhiyu-composer-draft-loss).
//   node --test scripts/test-zhiyu-composer-draft-loss.mjs
//
// No DOM/renderer in this repo's node lane, so this is a wiring gate over the
// two places that shipped the bug: RoomComposer cleared text/attachments BEFORE
// awaiting onSend, and the embed send had no catch for a rejected fetch. Both
// are ordering/error-handling facts, readable from the source.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const composer = fs.readFileSync(path.join(ROOT, "web/src/components/zhiyu/RoomComposer.tsx"), "utf8");
const embed = fs.readFileSync(path.join(ROOT, "web/src/pages/ZhiyuEmbedPage.tsx"), "utf8");

function block(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `missing ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, `missing ${endMarker} after ${startMarker}`);
  return src.slice(start, end);
}

test("RoomComposer clears text/attachments only after onSend resolves", () => {
  const submit = block(composer, "const submit = async () => {", "\n  };");
  const sendAt = submit.indexOf("await onSend");
  assert.ok(sendAt >= 0, "submit awaits onSend");
  const clearTextAt = submit.indexOf('setText("")');
  const clearRowsAt = submit.indexOf("setRows([])");
  assert.ok(clearTextAt >= 0, "submit clears the text");
  assert.ok(clearRowsAt >= 0, "submit clears the attachment rows");
  assert.ok(sendAt < clearTextAt, "text must be cleared only after a successful send");
  assert.ok(sendAt < clearRowsAt, "attachments must be kept until the send succeeds");
  assert.match(submit, /\}\s*catch\s*\{/, "a failed send keeps the draft (no clear before resolve)");
});

test("the embed send catches a rejected fetch instead of leaking it", () => {
  const send = block(embed, "const send = async (text: string) => {", "\n  };");
  assert.match(send, /\}\s*catch\s*\(/, "fetch rejection/network failure is caught and surfaced");
  assert.match(send, /setError\(/, "the visitor sees an error");
  assert.match(send, /throw\s+/, "the composer is told the send failed so it keeps the draft");
});
