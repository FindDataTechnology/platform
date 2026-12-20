// browser-steps 可达性探测（2026-12-17 Mac port-forward 误判事故）：
// steel 经 kubectl port-forward 首包 ~1.1s，原 500ms 阈值让三个候选全判
// 不可达 → regate 退回 local fallback（证据非集群浏览器）。
import test from "node:test";
import assert from "node:assert/strict";
import { createHttpReachabilityProbe } from "./browser-steps-probe.js";

test("慢但可答（800ms）→ reachable（阈值 5s 内）", async () => {
  const fetchImpl = async () => {
    await new Promise((r) => setTimeout(r, 800));
    return { status: 404 };
  };
  const p = createHttpReachabilityProbe({ fetchImpl, timeoutMs: 5000 });
  assert.equal(await p("http://127.0.0.1:19223"), true);
});

test("超时 → unreachable（有界，不是无限等）", async () => {
  const fetchImpl = (url, { signal }) => new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve({ status: 200 }), 10_000);
    signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); });
  });
  const p = createHttpReachabilityProbe({ fetchImpl, timeoutMs: 200 });
  const t0 = Date.now();
  assert.equal(await p("http://127.0.0.1:19223"), false);
  assert.ok(Date.now() - t0 < 3000, "应在阈值附近返回，不等满 10s");
});

test("缺 fetchImpl → false（判不出不冒充可达）", async () => {
  const p = createHttpReachabilityProbe({ fetchImpl: null });
  assert.equal(await p("http://127.0.0.1:19223"), false);
});
