#!/usr/bin/env node
// C:\facet\live-stage-watch-tool.mjs
// FACET work 节点（win-admin）的 tool executor 后端：JSON-RPC tools/call over HTTP。
// 工具 live_stage_watch：巡检 live-stage 五件套（server/brain/board/fetcher/OBS），
// 缺哪个就用计划任务 fd-live-* 在交互会话拉起哪个，最后跑 doctor.mjs 作为验收证据。
//
// 2027-01-01 教训：会话1（计划任务）看不到会话0（ssh）进程的 CommandLine，
// 所以健康判定一律走「端口/HTTP + 计划任务状态」这种不跨会话的探针，不再靠 cmdline 匹配。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.LIVE_STAGE_ROOT || path.resolve(HERE, "..");
const HOST = "127.0.0.1";
const PORT = Number(process.env.LIVE_STAGE_WATCH_PORT || 8791);
const LOG = path.join(ROOT, "out", "watch-tool.log");

function log(msg) {
  try {
    fs.mkdirSync(path.join(ROOT, "out"), { recursive: true });
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpOk(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return false;
    await r.text();
    return true;
  } catch {
    return false;
  }
}

function psOut(script, timeout = 20000) {
  try {
    return execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout })
      .replace(/^\uFEFF/, "")
      .trim();
  } catch {
    return "";
  }
}

function taskRunning(name) {
  const out = psOut(`(Get-ScheduledTask -TaskName '${name}' -ErrorAction SilentlyContinue).State`);
  return /^Running$/i.test(out.trim());
}

function schtasksRun(name) {
  try {
    execFileSync("schtasks", ["/Run", "/TN", name], { encoding: "utf8", timeout: 15000 });
    return "ok";
  } catch (e) {
    return "ERR " + String(e?.message || e).slice(0, 120);
  }
}

function obsRunning() {
  const out = psOut(`(Get-Process -Name obs64 -ErrorAction SilentlyContinue | Measure-Object).Count`);
  return Number(out.trim() || 0) > 0;
}

async function probe() {
  return {
    server: await httpOk("http://127.0.0.1:8787/stage.html"),
    board: await httpOk("http://127.0.0.1:8788/api/state"),
    brain: taskRunning("fd-live-brain"),
    fetcher: taskRunning("fd-live-fetcher"),
    obs: obsRunning(),
  };
}

/** 五件套是否都活着（OBS 只记录，不算失败：开播前手动开 OBS 是既有约定）。 */
const isHealthy = (p) => p.server && p.board && p.brain && p.fetcher;

export async function runWatch() {
  const before = await probe();
  const healed = [];
  if (!before.server) healed.push("server → schtasks /Run fd-live-server: " + schtasksRun("fd-live-server"));
  if (!before.brain) healed.push("brain → schtasks /Run fd-live-brain: " + schtasksRun("fd-live-brain"));
  if (!before.board) healed.push("board → schtasks /Run fd-live-board: " + schtasksRun("fd-live-board"));
  if (!before.fetcher) healed.push("fetcher → schtasks /Run fd-live-fetcher: " + schtasksRun("fd-live-fetcher"));
  if (healed.length) await sleep(5000);

  // 拉起后探针重试几次，避开刚启动时的连接抖动
  let after = await probe();
  for (let i = 0; i < 3 && !isHealthy(after); i += 1) {
    await sleep(1500);
    after = await probe();
  }

  let doctorOut = "";
  let doctorCode = 0;
  // 分层布局（仓内版）doctor 在 <StageRoot>/ops/doctor.mjs；旧扁平布局仍在 <StageRoot>/doctor.mjs
  const doctorPath = [path.join(ROOT, "ops", "doctor.mjs"), path.join(ROOT, "doctor.mjs")].find((p) => fs.existsSync(p)) || path.join(ROOT, "ops", "doctor.mjs");
  try {
    doctorOut = execFileSync(process.execPath, [doctorPath], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 90000,
    });
  } catch (e) {
    doctorCode = typeof e.status === "number" ? e.status : 1;
    doctorOut = String(e.stdout || "") + String(e.stderr || "");
  }

  const healthy = isHealthy(after);
  const verdict = healthy
    ? "五件套全部正常（server/board/brain/fetcher 都在）"
    : `五件套异常：${JSON.stringify(after)}`;
  const head =
    `live_stage_watch ${new Date().toISOString()} · ` +
    `探针=${JSON.stringify(before)} → ${JSON.stringify(after)} · ` +
    `已拉起: ${healed.length ? healed.join(" ; ") : "无（五件套都在）"} · ` +
    `OBS=${after.obs ? "在" : "未运行"}\n${verdict}（doctor exit=${doctorCode}，其输出附后仅供参考：大模型网关抖动不算值守失败）`;
  const text = head + "\n" + doctorOut.slice(-2000);
  return { text, isError: !healthy, healed, doctorCode, healthy };
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405, { "content-type": "text/plain" });
    res.end("POST only");
    return;
  }
  let body = "";
  req.on("data", (c) => {
    body += c;
  });
  req.on("end", async () => {
    let msg = null;
    try {
      msg = JSON.parse(body || "{}");
    } catch {
      send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      return;
    }
    const id = msg?.id ?? null;
    if (msg?.method === "tools/list") {
      send(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "live_stage_watch",
              description: "巡检 live-stage 五件套（server/brain/board/fetcher/OBS），缺哪个用计划任务拉起哪个，并跑 doctor.mjs",
              inputSchema: { type: "object", properties: {} },
            },
          ],
        },
      });
      return;
    }
    if (msg?.method === "tools/call" && msg?.params?.name === "live_stage_watch") {
      try {
        const out = await runWatch();
        log(`tools/call live_stage_watch isError=${out.isError} healed=${JSON.stringify(out.healed)} doctorCode=${out.doctorCode}`);
        send(res, 200, {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: out.text }], isError: out.isError },
        });
      } catch (e) {
        log(`tools/call threw: ${e?.message || e}`);
        send(res, 200, {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: "watch tool threw: " + String(e?.message || e) }], isError: true },
        });
      }
      return;
    }
    send(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "method or tool not found" } });
  });
});

server.on("error", (e) => {
  log("server error: " + (e?.message || e));
  if (e?.code === "EADDRINUSE") process.exit(0);
});
server.listen(PORT, HOST, () => log(`listening http://${HOST}:${PORT}`));
