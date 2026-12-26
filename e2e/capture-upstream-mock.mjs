#!/usr/bin/env node
// Mock upstream for the mobile long-recording Maestro lane.
//
// One OpenAI-compatible server answers both external calls the real capture
// routes make: audio transcriptions (ASR) and chat completions (AI minutes).
// Everything else in that lane is production code: the app's recorder seam
// uploads slices to server.js, the real capture routes store/merge them, the
// real minutes builder calls this stub, and the real local Zhiyu kernel writes
// the topic. CI has no model provider key, which is the only reason this file
// exists.
//
//   CAPTURE_UPSTREAM_PORT=3291 node e2e/capture-upstream-mock.mjs

import express from "express";

const PORT = Number(process.env.CAPTURE_UPSTREAM_PORT) || 3291;
const HOST = process.env.CAPTURE_UPSTREAM_HOST || "127.0.0.1";

const ASR_TEXT = "我们今天确认付款周期改为三十天，下周五前法务复核合同第三条。";
const MINUTES = {
  title: "合同付款周期评审",
  overview: "团队确认付款周期改为三十天，法务周五前复核合同第三条。",
  keyPoints: ["付款周期由六十天改为三十天", "法务周五前复核合同第三条"],
  decisions: ["付款周期按三十天执行"],
  actionItems: [{ task: "复核合同第三条", owner: "法务", due: "周五" }],
  followUps: ["违约金比例是否需要同步调整"],
};

const app = express();
app.get("/healthz", (_req, res) => res.json({ ok: true }));
// Registered before any JSON body parser: this route receives multipart audio
// and never decodes it.
app.post("/v1/audio/transcriptions", (req, res) => {
  req.resume();
  res.json({ text: ASR_TEXT });
});
app.post("/v1/chat/completions", express.json({ limit: "4mb" }), (_req, res) => {
  res.json({ choices: [{ message: { content: JSON.stringify(MINUTES) } }] });
});

app.listen(PORT, HOST, () => {
  console.log(`[capture-upstream-mock] listening on http://${HOST}:${PORT}`);
});