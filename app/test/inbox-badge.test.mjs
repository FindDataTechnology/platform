// 待办 tab badge derivation (openspec: wire-mobile-gaps-found-in-audit,
// tasks 2.1/2.2). The tab shell renders exactly what inboxBadgeLabel returns,
// so these assertions are the badge's contract: server count in, label out,
// absence stays absent.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  INBOX_BADGE_MAX,
  inboxBadgeLabel,
  inboxWaitingFrom,
  isInboxAbsent,
} from "../src/lib/inbox-badge.ts";

const envelope = (waiting) => ({ v: 1, sampledAt: 0, lanes: [], counts: { waiting, inflight: 0 } });

test("null/undefined waiting renders no badge (absent endpoint, not zero)", () => {
  assert.equal(inboxBadgeLabel(null), undefined);
  assert.equal(inboxBadgeLabel(undefined), undefined);
});

test("negative case: waiting 0 renders no '0' bubble", () => {
  assert.equal(inboxWaitingFrom(envelope(0)), 0);
  assert.equal(inboxBadgeLabel(0), undefined);
});

test("positive counts label as their decimal string", () => {
  for (const n of [1, 3, 42, 99]) assert.equal(inboxBadgeLabel(n), String(n));
});

test("badge is the server's 等你 count, never a client-side sum over items", () => {
  // Expiry and routing are the server's rules; the client must forward the
  // count verbatim even when the item list looks longer.
  const body = {
    v: 1,
    sampledAt: 0,
    lanes: [{ id: "fleet-decision", label: "Fleet", status: "ok", items: [{}, {}, {}, {}, {}] }],
    counts: { waiting: 3, inflight: 2 },
  };
  assert.equal(inboxWaitingFrom(body), 3);
  assert.equal(inboxBadgeLabel(inboxWaitingFrom(body)), "3");
});

test("malformed or absent counts degrade to null, then no badge", () => {
  for (const bad of [null, undefined, {}, { counts: null }, { counts: {} }, { counts: { waiting: "3" } }, { counts: { waiting: -1 } }, { counts: { waiting: Number.NaN } }]) {
    const waiting = inboxWaitingFrom(bad);
    assert.equal(waiting, null);
    assert.equal(inboxBadgeLabel(waiting), undefined);
  }
});

test("past the cap the badge reads 99+, so a long queue cannot widen the label", () => {
  assert.equal(inboxBadgeLabel(INBOX_BADGE_MAX), String(INBOX_BADGE_MAX));
  assert.equal(inboxBadgeLabel(INBOX_BADGE_MAX + 1), `${INBOX_BADGE_MAX}+`);
  assert.equal(inboxBadgeLabel(522), "99+");
});

test("404 is named as absence; other failures are not", () => {
  assert.equal(isInboxAbsent(new Error("inbox 404")), true);
  assert.equal(isInboxAbsent("inbox 404"), true);
  assert.equal(isInboxAbsent(new Error("inbox 500")), false);
  assert.equal(isInboxAbsent(new Error("offline")), false);
  assert.equal(isInboxAbsent(null), false);
});

test("wiring: the tab shell passes the pure label as tabBarBadge", () => {
  const dir = path.resolve(import.meta.dirname, "../src/app/(tabs)");
  const layout = readFileSync(path.join(dir, "_layout.tsx"), "utf8");
  assert.match(layout, /inboxBadgeLabel/);
  assert.match(layout, /tabBarBadge:\s*inboxBadge/);
  assert.match(layout, /useInboxWaiting\(/);

  // Same source: the inbox screen and the badge both read core fetchInbox and
  // publish through the same store setter.
  const screen = readFileSync(path.join(dir, "inbox.tsx"), "utf8");
  assert.match(screen, /fetchInbox/);
  assert.match(screen, /setInboxWaiting\(inboxWaitingFrom\(body\)\)/);
});
