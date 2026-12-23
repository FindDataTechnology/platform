// 复现：超过 maxBodyBytes 的请求体是否会打死 fd-payments 进程。
// 真进程 + 真 TCP；退出码 0 = 进程活着并给出 4xx，非 0 = 进程死/无响应。
import { spawn } from "node:child_process";
import { connect } from "node:net";

const child = spawn(process.execPath, ["-e", `
import { createPaymentsService, createServer } from "./fd-payments/src/index.js";
const service = createPaymentsService({ gateway: { async adjustBalance() { return { ok: true }; } } });
const server = createServer({ service, maxBodyBytes: 1024 });
server.listen(0, "127.0.0.1", () => console.log("PORT=" + server.address().port));
`], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });

let out = "";
let err = "";
child.stdout.on("data", (d) => { out += d; });
child.stderr.on("data", (d) => { err += d; });

const waitPort = () => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("no PORT line")), 8000);
  const tick = setInterval(() => {
    const m = /PORT=(\d+)/.exec(out);
    if (m) { clearInterval(tick); clearTimeout(timer); resolve(Number(m[1])); }
  }, 25);
});

const send = (port, body) => new Promise((resolve) => {
  const socket = connect(port, "127.0.0.1", () => {
    socket.write(`POST /debit HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`);
    socket.write(body);
  });
  let data = "";
  socket.on("data", (d) => { data += d.toString(); });
  socket.on("close", () => resolve(data));
  socket.on("error", () => resolve(data));
  setTimeout(() => { socket.destroy(); resolve(data); }, 3000);
});

const port = await waitPort().catch((e) => { console.error(e.message, out, err); child.kill("SIGKILL"); process.exit(2); });
const big = "x".repeat(5000);
const body = JSON.stringify({ owner: "alice", amount: 1, idempotencyKey: "k", pad: big });
const response = await send(port, body);
await new Promise((r) => setTimeout(r, 300));
const alive = child.exitCode === null;
const status = /^HTTP\/1\.1 (\d+)/.exec(response)?.[1] ?? "none";
console.log(JSON.stringify({ alive, exitCode: child.exitCode, status, response: response.slice(0, 160), stderr: err.slice(0, 300) }));
child.kill("SIGKILL");
process.exit(alive && /^4\d\d$/.test(status) ? 0 : 1);
