// Steward admit 候选过滤：只对 merge 卡待收口的 change spawn `tide admit`。
import test from "node:test";
import assert from "node:assert/strict";
import { stewardAdmitCandidatesOf } from "./tide-drive.mjs";

const c = (id, extra = {}) => ({ changeId: id, cards: [], ...extra });
const merge = (status) => ({ taskId: `bl-${Math.random().toString(36).slice(2)}--merge`, kind: "review", status });

test("只保留有待收口 merge 卡的 change（ready/offered/blocked/failed）", () => {
  const out = stewardAdmitCandidatesOf([
    c("ready", { cards: [merge("ready")] }),
    c("blocked", { cards: [merge("blocked")] }),
    c("failed", { cards: [merge("failed")] }),
    c("done", { cards: [merge("done")] }),
    c("impl-only", { cards: [{ taskId: "x--1.1", kind: "implement", status: "blocked" }] }),
    c("archived", { archived: "2026-12-01-archived", cards: [merge("ready")] }),
    c("paused", { poolPaused: true, cards: [merge("ready")] }),
    c("drained", { poolDrained: true, cards: [merge("ready")] }),
    c("env-only", { envGatedOnly: true, cards: [merge("ready")] }),
    c("unapproved", { approval: { status: "proposed" }, cards: [merge("ready")] }),
  ]);
  assert.deepEqual(out.map((x) => x.changeId), ["ready", "blocked", "failed"]);
});

test("无 merge 卡的普通 pool change 不触发 admit spawn", () => {
  assert.equal(stewardAdmitCandidatesOf([c("a"), c("b", { cards: [{ taskId: "b--1.1", kind: "implement", status: "ready" }] })]).length, 0);
});
