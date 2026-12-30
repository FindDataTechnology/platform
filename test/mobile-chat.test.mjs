import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { evaluateMobileChat } from "../scripts/mobile-parity-gate.mjs";

import {
  MOBILE_CHAT_CAP,
  MOBILE_CHAT_SCHEMA,
  MOBILE_CHAT_SCOPE,
  appendLine,
  beginSend,
  mergeTranscript,
  parseTranscript,
  pendingLines,
  resolveSend,
  restoreNote,
  retryTarget,
  linesFromTurns,
  serializeTranscript,
  trimTranscript,
} from "../packages/core/src/mobile-chat.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const coreSource = () => fs.readFileSync(path.join(ROOT, "packages/core/src/mobile-chat.ts"), "utf8");
const appPage = () => fs.readFileSync(path.join(ROOT, "app/src/app/(tabs)/index.tsx"), "utf8");
const mpPage = () => fs.readFileSync(path.join(ROOT, "miniapp/src/pages/chat/index.tsx"), "utf8");
const bothClients = () => ({ miniapp: mpPage(), app: appPage() });

const line = (id, extra = {}) => ({ id, role: "user", text: `t-${id}`, at: 1, state: "sent", ...extra });

test("trim keeps the tail and respects the cap", () => {
  const lines = Array.from({ length: MOBILE_CHAT_CAP + 5 }, (_, i) => line(`l${i}`));
  const kept = trimTranscript(lines, MOBILE_CHAT_CAP);
  assert.equal(kept.length, MOBILE_CHAT_CAP);
  assert.equal(kept[0].id, "l5");
  assert.equal(trimTranscript(lines, 0).length, 0);
});

test("append replaces an existing id in place instead of duplicating", () => {
  const base = [line("a", { text: "old" })];
  const next = appendLine(base, line("a", { text: "new" }));
  assert.equal(next.length, 1);
  assert.equal(next[0].text, "new");
});

test("a prompt starts pending and never claims to be sent", () => {
  const after = beginSend([], { id: "u1", text: "hi", at: 10 });
  assert.equal(after.length, 1);
  assert.equal(after[0].state, "pending");
  assert.deepEqual(pendingLines(after).map((l) => l.id), ["u1"]);
});

test("a failed send keeps the prompt visible as failed, with no invented reply", () => {
  const pending = beginSend([], { id: "u1", text: "hi", at: 10 });
  const failed = resolveSend(pending, { id: "u1", ok: false, at: 11, failureKey: "network" });
  assert.equal(failed.length, 1);
  assert.equal(failed[0].state, "failed");
  assert.equal(failed[0].failureKey, "network");
  assert.equal(retryTarget(failed)?.id, "u1");
});

test("a successful send marks the prompt sent and appends the reply once", () => {
  const pending = beginSend([], { id: "u1", text: "hi", at: 10 });
  const sent = resolveSend(pending, { id: "u1", ok: true, replyText: "yo", replyId: "u1:reply", at: 12 });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].state, "sent");
  assert.equal(sent[1].role, "assistant");
  assert.equal(sent[1].state, "sent");
  const again = resolveSend(sent, { id: "u1", ok: true, replyText: "yo", replyId: "u1:reply", at: 12 });
  assert.equal(again.length, 2, "replay of the same reply must not duplicate the bubble");
});

test("a retry reuses the same line id so the bubble is replaced, not doubled", () => {
  let lines = beginSend([], { id: "u1", text: "hi", at: 10 });
  lines = resolveSend(lines, { id: "u1", ok: false, at: 11, failureKey: "network" });
  lines = beginSend(lines, { id: "u1", text: "hi", at: 12 });
  assert.equal(lines.length, 1);
  assert.equal(lines[0].state, "pending");
  lines = resolveSend(lines, { id: "u1", ok: true, replyText: "ok", at: 13 });
  assert.equal(lines.length, 2);
});

test("retryTarget is the newest failed user line, null when nothing failed", () => {
  const lines = [line("a", { state: "failed" }), line("b", { role: "assistant" }), line("c", { state: "failed" })];
  assert.equal(retryTarget(lines)?.id, "c");
  assert.equal(retryTarget([line("a")]), null);
});

test("serialize/parse round-trips with a timestamp", () => {
  const lines = beginSend([], { id: "u1", text: "hi", at: 10 });
  const raw = serializeTranscript(lines, 99);
  const parsed = parseTranscript(raw);
  assert.equal(parsed?.savedAt, 99);
  assert.deepEqual(parsed?.lines, lines);
  assert.match(raw, new RegExp(MOBILE_CHAT_SCHEMA));
});

test("an unreadable cache is null — never an empty conversation", () => {
  assert.equal(parseTranscript(null), null);
  assert.equal(parseTranscript(""), null);
  assert.equal(parseTranscript("{oops"), null);
  assert.equal(parseTranscript(JSON.stringify({ schema: "other/1", lines: [], savedAt: 1 })), null);
  assert.equal(parseTranscript(JSON.stringify({ schema: MOBILE_CHAT_SCHEMA, lines: [], savedAt: "1" })), null);
  assert.equal(
    parseTranscript(JSON.stringify({ schema: MOBILE_CHAT_SCHEMA, lines: [{ id: "x" }], savedAt: 1 })),
    null,
    "a cache whose rows are all broken is not a transcript",
  );
});

test("parse drops individual bad rows but keeps the good ones", () => {
  const raw = JSON.stringify({
    schema: MOBILE_CHAT_SCHEMA,
    lines: [line("a"), { id: "" }, { id: "b", role: "user", text: "ok", at: 2 }],
    savedAt: 5,
  });
  const parsed = parseTranscript(raw);
  assert.deepEqual(parsed?.lines.map((l) => l.id), ["a", "b"]);
  assert.equal(parsed?.lines[1].state, "sent", "unknown state degrades to sent, not to a fake pending");
});

test("merging a cached transcript never doubles live lines and keeps live state", () => {
  const cached = [line("a"), line("b", { state: "sent" })];
  const live = [line("b", { state: "failed" }), line("c")];
  const merged = mergeTranscript(live, cached);
  assert.deepEqual(merged.map((l) => l.id), ["a", "b", "c"]);
  assert.equal(merged[1].state, "failed", "live send state wins over the cache");
});

test("the restore note is silent when there is nothing restored", () => {
  const label = (then, now) => `${now - then}ms`;
  assert.equal(restoreNote(null, 100, label), "");
  assert.equal(restoreNote(40, 100, label), "60ms");
  assert.equal(MOBILE_CHAT_SCOPE, "chat");
});

test("the app chat screen persists, restores, and offers a retry", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const page = fs.readFileSync(path.join(root, "app/src/app/(tabs)/index.tsx"), "utf8");
  for (const needle of [
    "readChatCache",
    "writeChatCache",
    "beginSend",
    "resolveSend",
    "mergeTranscript",
    "cacheAgeLabel",
    'testID="chat-retry"',
    'testID="chat-restored"',
  ]) {
    assert.ok(page.includes(needle), `app chat page must use ${needle}`);
  }
  assert.ok(
    !/setMessages\(\(prev\) => \[\.\.\.prev, \{ id: \+\+seq\.current, role: "assistant"/.test(page),
    "a reply must only be appended through resolveSend (never straight off a failure)",
  );
});

test("the gate turns red when a prompt can look sent after a failed send", () => {
  const ok = evaluateMobileChat({ coreSource: coreSource(), clients: bothClients() });
  assert.equal(ok.ok, true);
  const noFailed = evaluateMobileChat({
    coreSource: coreSource().replace(/"failed"/g, '"sent"'),
    clients: bothClients(),
  });
  assert.equal(noFailed.ok, false);
  assert.ok(noFailed.problems.some((p) => p.includes("failed")));
});

test("the gate turns red when the retry entry disappears", () => {
  const red = evaluateMobileChat({
    coreSource: coreSource(),
    clients: { ...bothClients(), app: appPage().replace('testID="chat-retry"', 'testID="x"') },
  });
  assert.equal(red.ok, false);
  const noRestore = evaluateMobileChat({
    coreSource: coreSource(),
    clients: { ...bothClients(), app: appPage().replace('testID="chat-restored"', 'testID="y"') },
  });
  assert.equal(noRestore.ok, false);
});

test("the gate turns red when either client loses its offline banner", () => {
  const noAppBanner = evaluateMobileChat({
    coreSource: coreSource(),
    clients: { ...bothClients(), app: appPage().replace('testID="chat-offline"', 'testID="z"') },
  });
  assert.equal(noAppBanner.ok, false);
  const noMpBanner = evaluateMobileChat({
    coreSource: coreSource(),
    clients: { ...bothClients(), miniapp: mpPage().replace(/mp-chat-offline/g, "gone") },
  });
  assert.equal(noMpBanner.ok, false);
  assert.ok(noMpBanner.problems.some((p) => p.includes("mp-chat-offline")));
});

test("the gate turns red when the kernel reaches for a client storage", () => {
  const red = evaluateMobileChat({
    coreSource: `${coreSource()}\nexport const online = navigator.onLine;`,
    clients: bothClients(),
  });
  assert.equal(red.ok, false);
  assert.ok(red.problems.some((p) => p.includes("耦合")));
});

test("the gate turns red when a chat screen is gone", () => {
  const red = evaluateMobileChat({ coreSource: coreSource(), clients: { app: appPage() } });
  assert.equal(red.ok, false);
  assert.ok(red.problems.some((p) => p.includes("对话页缺失")));
});

test("lines derived from store turns keep only confirmed text", () => {
  const now = 1_000;
  const lines = linesFromTurns(
    [
      { role: "user", text: "你好", at: 10 },
      { role: "assistant", blocks: [{ type: "text", text: "在" }, { type: "text", text: "的" }] },
      { role: "system" },
      { role: "user", text: "   " },
    ],
    now,
  );
  assert.deepEqual(lines.map((l) => l.text), ["你好", "在\n的"]);
  assert.ok(lines.every((l) => l.state === "sent"), "缓存只记服务端已确认的行");
  assert.equal(linesFromTurns([], now).length, 0);
});
