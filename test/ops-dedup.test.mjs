// us-fleet-ingest-native-per-os A5：观测事件去抖——心跳每轮都带，磁盘/服务只在变化时带。
import test from "node:test";
import assert from "node:assert/strict";
import { filterChangedEvents, eventKey } from "../lib/ops-dedup.js";

const heartbeat = (at = 1) => ({ kind: "heartbeat", subject: "host-a", payload: { at, load1: 0.5 } });
const disk = (usedPct = 62) => ({ kind: "disk.pressure", subject: "/", severity: "info", payload: { usedPct } });
const svc = (name, running = true) => ({ kind: "service.state", subject: name, severity: "info", payload: { state: running ? "running" : "missing" } });

test("eventKey 由 kind 与 subject 组成：同一磁盘/服务才算同一个身份", () => {
  assert.equal(eventKey(disk()), "disk.pressure|/");
  assert.equal(eventKey(svc("k3s")), "service.state|k3s");
  assert.notEqual(eventKey(svc("k3s")), eventKey(svc("containerd")));
});

test("第一次什么都上报，并且记下指纹", () => {
  const out = filterChangedEvents([heartbeat(), disk(), svc("k3s")], {});
  assert.equal(out.events.length, 3);
  assert.equal(out.dropped, 0);
  assert.equal(Object.keys(out.fingerprints).length, 2);
});

test("稳态第二轮：心跳照报，重复的磁盘与服务被丢掉", () => {
  const first = filterChangedEvents([heartbeat(1), disk(62), svc("k3s")], {});
  const second = filterChangedEvents([heartbeat(2), disk(62), svc("k3s")], first.fingerprints);
  assert.deepEqual(second.events.map((e) => e.kind), ["heartbeat"]);
  assert.equal(second.dropped, 2);
});

test("值变了就上报：盘从 62% 涨到 91%", () => {
  const first = filterChangedEvents([disk(62)], {});
  const second = filterChangedEvents([disk(91)], first.fingerprints);
  assert.equal(second.events.length, 1);
  assert.equal(second.events[0].payload.usedPct, 91);
});

test("严重度变化也算变化（info → warn）", () => {
  const a = filterChangedEvents([{ ...disk(95), severity: "info" }], {});
  const b = filterChangedEvents([{ ...disk(95), severity: "warn" }], a.fingerprints);
  assert.equal(b.events.length, 1);
});

test("服务从 running 变 missing 必须上报——这正是要让人看见的那一条", () => {
  const a = filterChangedEvents([svc("k3s", true)], {});
  const b = filterChangedEvents([svc("k3s", false)], a.fingerprints);
  assert.equal(b.events.length, 1);
  assert.equal(b.events[0].payload.state, "missing");
});

test("指纹坏了/不是对象时不死循环也不崩：按空指纹处理", () => {
  for (const bad of [null, undefined, "x", 42]) {
    const out = filterChangedEvents([disk(), svc("k3s")], bad);
    assert.equal(out.events.length, 2);
  }
  const out = filterChangedEvents(null, {});
  assert.deepEqual(out.events, []);
});

test("不修改传入的指纹对象（调用方可能还要用它做对比）", () => {
  const original = {};
  const out = filterChangedEvents([disk()], original);
  assert.deepEqual(original, {});
  assert.equal(Object.keys(out.fingerprints).length, 1);
});
