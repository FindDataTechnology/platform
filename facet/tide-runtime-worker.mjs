// Worker-thread collector: tide-runtime.js 的同步 ps/psql/tail 都在这里执行，
// facet 主事件循环只等消息，不被子进程和 PG 查询阻塞。
import { parentPort, workerData } from "node:worker_threads";
import { collectRuntimeSnapshot } from "./tide-runtime.js";

try {
  const snapshot = collectRuntimeSnapshot(workerData ?? {});
  parentPort.postMessage({ ok: true, snapshot });
} catch (err) {
  parentPort.postMessage({ ok: false, error: String(err?.stack ?? err) });
}