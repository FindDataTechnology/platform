// ── Trial handoff rules (complete-creator-loop D2) ──────────────────────────
//
//   node --test scripts/test-trial-handoff.mjs
//
// 钉住的契约：
//   · 未发布的草稿不可试——不是「先禁用按钮」，是结构上装不了
//     （install 只收 {packId, version}，清单由服务端回市场取）；
//   · 跨域深链带 pack 引用与 trial 意图标记，形状与 deploy 交接同一条；
//   · 交接 URL 不夹带任何质量结论（不是「已验证」）。

import assert from "node:assert/strict";
import { test } from "node:test";

const { trialTarget, trialHandoffHref } = await import("../web/src/lib/trialHandoff.ts");

test("a published draft can be tried, by id", () => {
  assert.deepEqual(trialTarget({ publishedPackId: "packs-abc123" }), { ok: true, packId: "packs-abc123" });
  assert.deepEqual(trialTarget({ publishedPackId: "  packs-abc123  " }), { ok: true, packId: "packs-abc123" });
});

test("a never-published draft cannot be tried — there is nothing to install", () => {
  assert.deepEqual(trialTarget({ publishedPackId: null }), { ok: false, reason: "unpublished" });
  assert.deepEqual(trialTarget({}), { ok: false, reason: "unpublished" });
  assert.deepEqual(trialTarget({ publishedPackId: "   " }), { ok: false, reason: "unpublished" });
  assert.deepEqual(trialTarget(null), { ok: false, reason: "unpublished" });
});

test("the cross-domain handoff carries the pack reference and the trial marker", () => {
  const href = trialHandoffHref("https://platform.finddatatech.cloud", "packs-abc123");
  const url = new URL(href);
  assert.equal(url.origin, "https://platform.finddatatech.cloud");
  assert.equal(url.pathname, "/packs", "same doorway the deploy handoff uses");
  assert.equal(url.searchParams.get("deployCastPack"), "packs-abc123");
  assert.equal(url.searchParams.get("trial"), "1");
});

test("a trailing slash on the run origin does not double up", () => {
  const href = trialHandoffHref("https://platform.finddatatech.cloud///", "p1");
  assert.ok(href.startsWith("https://platform.finddatatech.cloud/packs?"), href);
});

test("the handoff makes no quality claim", () => {
  const href = trialHandoffHref("https://x.test", "p1");
  for (const word of ["verified", "validated", "approved", "已通过", "已验证"]) {
    assert.equal(href.includes(word), false, `${word} must not appear in a trial link`);
  }
});

// ── The unified handoff (conversational-build-and-trial 3.1/3.2) ───────────
//
// Every "try it" entry reduces to Try(target, context, firstPrompt) and lands
// on the ONE chat page: each target kind maps onto that page's existing
// deep-link params; an unknown target or empty id is REFUSED by name (never
// silently dropped onto a bare /chat); the first turn is prefilled, never
// auto-sent unless the handoff says so.

import { buildTrialHandoff } from "../web/src/lib/trialHandoff.ts";
import { parseDomainEntry } from "../web/src/lib/domainEntry.ts";

const params = (path) => new URLSearchParams(path.split("?")[1] || "");

test("a domain handoff carries domain, context and the prompt", () => {
  const h = buildTrialHandoff({ kind: "domain", id: "legal" }, "法律领域页", "帮我起草一份起诉状");
  assert.equal(h.ok, true);
  if (!h.ok) return;
  const q = params(h.path);
  assert.equal(q.get("domain"), "legal");
  assert.equal(q.get("ctx"), "法律领域页");
  assert.equal(q.get("prompt"), "帮我起草一份起诉状");
  assert.equal(q.get("autosend"), null, "no auto-send unless asked");
});

test("agent/preset/pack/deployment ride the preset param", () => {
  for (const kind of ["agent", "preset", "pack", "deployment"]) {
    const h = buildTrialHandoff({ kind, id: "x1" });
    assert.equal(h.ok, true, kind);
    if (h.ok) assert.equal(params(h.path).get("preset"), "x1", kind);
  }
});

test("a team handoff rides the cluster param", () => {
  const h = buildTrialHandoff({ kind: "team", id: "legal-team" });
  assert.equal(h.ok, true);
  if (h.ok) assert.equal(params(h.path).get("cluster"), "legal-team");
});

test("auto-send only when explicitly declared", () => {
  const on = buildTrialHandoff({ kind: "domain", id: "d" }, null, "hi", { autosend: true });
  const off = buildTrialHandoff({ kind: "domain", id: "d" }, null, "hi", { autosend: false });
  assert.equal(on.ok && params(on.path).get("autosend"), "1");
  assert.equal(off.ok && params(off.path).get("autosend"), null);
});

test("an unknown target is refused, not silently landed on /chat", () => {
  assert.deepEqual(buildTrialHandoff({ kind: "wand", id: "x" }), { ok: false, reason: "unknown-target" });
  assert.deepEqual(buildTrialHandoff(null), { ok: false, reason: "unknown-target" });
});

test("an empty id is refused", () => {
  assert.deepEqual(buildTrialHandoff({ kind: "domain", id: "  " }), { ok: false, reason: "missing-id" });
});

test("the chat page parses the same params back", () => {
  const h = buildTrialHandoff({ kind: "domain", id: "legal" }, "法律领域页", "起草", { autosend: true });
  assert.equal(h.ok, true);
  if (!h.ok) return;
  const entry = parseDomainEntry(h.path.split("?")[1]);
  assert.equal(entry.domain, "legal");
  assert.equal(entry.context, "法律领域页");
  assert.equal(entry.prompt, "起草");
  assert.equal(entry.autosend, true);
});
