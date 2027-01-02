// ── facet 端口交接：撞上 EADDRINUSE 时「等端口」，不要「崩进程」───────────────
//
// 为什么需要这个：线上 facet 是 **hostNetwork + 单副本**（strategy: Recreate），
// 一个 pod 独占节点上的 3200。滚动更新/回滚交替时，旧进程哪怕只多占了几十秒的
// 端口，新进程就 `EADDRINUSE` 直接崩 → kubelet 重启 → 再崩，把这个窗口放大成
// 几分钟的 502（实测 fd-prod 的 facet 就是这么起不来的，日志只有一行
// `[gateway] uncaught exception: listen EADDRINUSE 0.0.0.0:3200`）。
//
// 语义：EADDRINUSE 且还没到 deadline → 退避重试；其它错误、或超时 → 交给 onFatal。
// 这样「端口还没放开」变成一个可等的状态，而不是一次进程死亡。

/**
 * 在 server 上按 port/host 监听，遇到 EADDRINUSE 退避重试。
 *
 * @param {import("node:net").Server} server  已创建但未 listen 的 server
 * @param {object} opts
 * @param {number} opts.port
 * @param {string} [opts.host]
 * @param {number} [opts.retryMs=90000]        最多等多久
 * @param {number} [opts.intervalMs=2000]      重试间隔
 * @param {(msg:string)=>void} [opts.log]
 * @param {()=>void} [opts.onListening]
 * @param {(err:Error)=>void} [opts.onFatal]
 * @returns {import("node:net").Server}
 */
export function listenWithRetry(server, opts = {}) {
  const {
    port,
    host,
    retryMs = 90000,
    intervalMs = 2000,
    log = (msg) => console.log(msg),
    onListening,
    onFatal,
  } = opts;
  if (!Number.isFinite(Number(port))) throw new Error("listenWithRetry 需要 port");
  const deadline = Date.now() + retryMs;
  let attempt = 0;

  const tryListen = () => {
    attempt += 1;
    const handleError = (err) => {
      server.removeListener("listening", handleListening);
      const busy = err && err.code === "EADDRINUSE";
      if (busy && Date.now() < deadline) {
        log(`[facet] 端口 ${port} 仍被占用（EADDRINUSE，第 ${attempt} 次），${intervalMs}ms 后重试`);
        setTimeout(tryListen, intervalMs);
        return;
      }
      if (onFatal) onFatal(err);
      else throw err;
    };
    const handleListening = () => {
      server.removeListener("error", handleError);
      if (attempt > 1) log(`[facet] 端口 ${port} 在第 ${attempt} 次尝试时拿到`);
      if (onListening) onListening();
    };
    server.once("error", handleError);
    server.once("listening", handleListening);
    if (host) server.listen(port, host);
    else server.listen(port);
  };

  tryListen();
  return server;
}
