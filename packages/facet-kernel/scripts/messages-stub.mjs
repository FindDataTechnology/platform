// ── Local Anthropic-Messages stub (verification helper) ──────────────────────
//
// One endpoint, one canned assistant answer, streaming SSE in the exact shape
// both consumers parse:
//   · claude-agent-acp → Claude Code → POST {base}/v1/messages
//   · dsh's Messages adapter → POST {base}/v1/messages
// Everything else answers 404 with a JSON error (and is logged), so a run that
// needs any other endpoint is visible instead of guessing.
//
// Not part of the package's published files (package.json `files` ships src,
// dsh-profile, README, CHANGELOG only): this is test scaffolding.

import http from "node:http";

/**
 * @param {{ text?: string, model?: string, onRequest?: Function }} [options]
 * @returns {Promise<{ url: string, port: number, requests: object[], close: Function }>}
 */
export async function startMessagesStub({ text = "Hello from the local stub.", model = "stub-model", onRequest = null } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const entry = {
        method: req.method,
        url: req.url,
        auth: req.headers["x-api-key"] ? "x-api-key" : req.headers.authorization ? "authorization" : "none",
        bodyBytes: body.length,
      };
      requests.push(entry);
      try {
        onRequest?.(entry, body);
      } catch { /* observation must never break the stub */ }
      if (req.method !== "POST" || !/\/v1\/messages(\?|$)/.test(req.url ?? "")) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: `no stub route for ${req.url}` } }));
        return;
      }
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const send = (type, payload) => res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
      send("message_start", {
        type: "message_start",
        message: {
          id: "msg_local_stub",
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 9, output_tokens: 0 },
        },
      });
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } });
      send("message_stop", { type: "message_stop" });
      res.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
