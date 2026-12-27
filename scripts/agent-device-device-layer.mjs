#!/usr/bin/env node
// agent-device device layer driver — 在设备主机（或经 proxy / ssh -L 连到设备主机）
// 上真跑 agent-device 的验收回路，并把每一步的 argv/退出码/输出摘要落成回执。
//
//   node scripts/agent-device-device-layer.mjs roundtrip \
//     --platform web --target https://example.com --press 'role=link' \
//     --screenshot artifacts/shot.png --out artifacts/receipt.json
//
//   node scripts/agent-device-device-layer.mjs missing-device \
//     --platform web --target https://example.com --device "No Such Device" \
//     --out artifacts/missing.json
//
// 设备主机怎么装配：
//   - 本机：npm i -g agent-device@0.22.17（Node ≥ 22.12；--platform web 需要 Node ≥ 24）
//   - 远端：设备主机上 `agent-device proxy --port 4310 --daemon-auth-token <token>`，
//     客户端 `ssh -N -L 14310:127.0.0.1:4310 <host>` 后
//     `agent-device connect proxy --daemon-base-url http://127.0.0.1:14310/agent-device --daemon-auth-token <token> --session <name>`。
//     回执里的 transport / tunnel / daemon_host 由调用方用 flag 如实标注。
//
// 这个脚本不会伪造成功：doctor 不绿、任一步失败、PNG 不是真 PNG、close 后 session
// 还在列表里，都会写 ok:false 并以非 0 退出。

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  RECEIPT_SCHEMA,
  STORY_ID,
  REQUIRED_MISSING_DEVICE_CODE,
  parseJsonLoose,
  pngInfo,
  sha256Hex,
  doctorSummary,
} from "../lib/agent-device-device-layer.js";

const USAGE = `Usage:
  node scripts/agent-device-device-layer.mjs roundtrip --platform <p> --target <app|url> [options]
  node scripts/agent-device-device-layer.mjs missing-device --platform <p> --target <app|url> --device <name> [options]

Options:
  --device <name>         agent-device --device
  --press <selector|@ref> roundtrip 的 press 目标（缺省用 snapshot 的第一个 @ref）
  --session <name>        agent-device 会话名（缺省 ad-<platform>-<ts>）
  --screenshot <file.png> PNG 落盘路径（缺省 ./agent-device-<platform>.png）
  --out <receipt.json>    回执落盘路径（缺省打印到 stdout）
  --bin <path>            agent-device 可执行文件（缺省 $AGENT_DEVICE_BIN 或 PATH 上的 agent-device）
  --timeout-ms <ms>       单条命令超时（缺省 120000）
  --doctor-json <file>    proxy/ssh -L 模式：把设备主机上跑好的 `agent-device doctor --platform <p> --json` 输出交进来（客户端本地没有设备，doctor 只能在设备主机跑）
  --transport <label>     回执标注：local | proxy+ssh-L（缺省 local）
  --daemon-host <label>   回执标注：设备主机描述（如 cheap9-cloud-linux-docker）
  --tunnel <cmd>          回执标注：ssh -L 隧道命令原文
  --proxy-base-url <url>  回执标注：客户端看到的 daemon base URL
  --host-label <label>    回执标注：采集机标签
  --disconnect            close 后顺带 disconnect 并记录 connection status
  --help`;

function parseArgv(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") {
      out.flags.help = true;
      continue;
    }
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const key = a.slice(2);
    const boolKeys = new Set(["disconnect", "help"]);
    if (boolKeys.has(key)) {
      out.flags[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`flag --${key} 缺少值`);
    out.flags[key] = value;
    i++;
  }
  return out;
}

function nowIso() {
  return new Date().toISOString();
}

function safeSession(raw) {
  return String(raw).replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 64);
}

function emitReceipt(receipt, outPath) {
  const text = JSON.stringify(receipt, null, 2) + "\n";
  if (outPath) {
    const abs = path.resolve(outPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  const line = {
    ok: receipt.ok,
    scenario: receipt.scenario,
    session: receipt.agent_device?.session ?? receipt.request?.session ?? null,
    out: outPath ? path.resolve(outPath) : null,
  };
  process.stdout.write(JSON.stringify(line) + "\n");
}

function main() {
  const { _, flags } = parseArgv(process.argv.slice(2));
  if (flags.help || _.length === 0) {
    process.stdout.write(USAGE + "\n");
    process.exit(flags.help ? 0 : 2);
  }
  const mode = _[0];
  if (mode !== "roundtrip" && mode !== "missing-device") {
    process.stderr.write(`unknown mode: ${mode}\n${USAGE}\n`);
    process.exit(2);
  }
  const platform = flags.platform;
  const target = flags.target;
  if (!platform || !target) {
    process.stderr.write("--platform 与 --target 必填\n");
    process.exit(2);
  }
  if (mode === "missing-device" && !flags.device) {
    process.stderr.write("missing-device 必须给 --device <不存在的设备名>\n");
    process.exit(2);
  }

  const bin = flags.bin || process.env.AGENT_DEVICE_BIN || "agent-device";
  const timeoutMs = Number(flags["timeout-ms"] ?? 120000);
  const session = safeSession(
    flags.session || `ad-${platform}-${Date.now().toString(36)}`
  );
  const env = { ...process.env, AGENT_DEVICE_SESSION: session };

  function run(args) {
    const started = Date.now();
    const res = spawnSync(bin, args, {
      encoding: "utf8",
      timeout: timeoutMs,
      env,
      maxBuffer: 32 * 1024 * 1024,
    });
    const durationMs = Date.now() - started;
    const stdout = typeof res.stdout === "string" ? res.stdout : "";
    const stderr = typeof res.stderr === "string" ? res.stderr : "";
    const parsed = parseJsonLoose(stdout) ?? parseJsonLoose(stderr);
    const entry = {
      argv: [bin, ...args],
      exit_code: typeof res.status === "number" ? res.status : res.error ? -1 : 0,
      duration_ms: durationMs,
    };
    if (res.error) {
      entry.spawn_error = String(res.error.message ?? res.error);
      if (res.error.code === "ETIMEDOUT") entry.timed_out = true;
    }
    return { entry, stdout, stderr, parsed };
  }

  function hostInfo() {
    return {
      label: flags["host-label"] || os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      release: os.release(),
      transport: flags.transport || "local",
      daemon_host: flags["daemon-host"] || null,
      tunnel: flags.tunnel || null,
      proxy_base_url: flags["proxy-base-url"] || null,
    };
  }

  function cleanupFacts() {
    const list = run(["session", "list", "--json"]);
    const sessions = Array.isArray(list.parsed?.data?.sessions)
      ? list.parsed.data.sessions
      : [];
    const names = sessions.map((s) => String(s?.name ?? "")).filter(Boolean);
    const sessionListedAfter = names.includes(session);

    let disconnect = null;
    if (flags.disconnect) {
      const d = run(["disconnect", "--session", session]);
      disconnect = {
        argv: d.entry.argv,
        exit_code: d.entry.exit_code,
        ok: d.entry.exit_code === 0,
        message:
          String(d.parsed?.data?.message ?? d.parsed?.error?.message ?? d.stderr ?? "")
            .trim()
            .slice(0, 300) || null,
      };
    }
    const status = run(["connection", "status", "--session", session, "--json"]);
    const connected =
      typeof status.parsed?.data?.connected === "boolean"
        ? status.parsed.data.connected
        : null;
    return {
      checked_immediately_after_close: true,
      wait_ms: 0,
      session,
      sessions_after: names,
      session_listed_after: sessionListedAfter,
      disconnect,
      connection_connected_after: connected,
      residual_lease: sessionListedAfter || connected === true,
    };
  }

  if (mode === "roundtrip") {
    const screenshotPath = path.resolve(
      flags.screenshot || `./agent-device-${platform}.png`
    );
    const host = hostInfo();
    const agentDevice = {
      bin,
      version: String(hostInfoVersion(bin, env) ?? ""),
      session,
    };

    let doctor;
    if (flags["doctor-json"]) {
      const doctorPath = path.resolve(flags["doctor-json"]);
      const parsedDoctor = parseJsonLoose(fs.readFileSync(doctorPath, "utf8"));
      doctor = doctorSummary(parsedDoctor, parsedDoctor?.data?.status === "pass" ? 0 : 1);
      doctor.source = path.basename(doctorPath);
    } else {
      const doctorRun = run(["doctor", "--platform", platform, "--json"]);
      doctor = doctorSummary(doctorRun.parsed, doctorRun.entry.exit_code);
      doctor.source = "client-local";
    }
    const base = {
      schema: RECEIPT_SCHEMA,
      story: STORY_ID,
      scenario: flags.scenario || "A1",
      captured_at: nowIso(),
      host,
      agent_device: agentDevice,
      request: {
        platform,
        target,
        device: flags.device || null,
        press: flags.press || null,
        session,
      },
    };

    if (doctor.status !== "pass" || doctor.exit_code !== 0) {
      const receipt = {
        ...base,
        ok: false,
        doctor,
        error: { message: `doctor 未全绿：${doctor.summary || "unknown"}` },
      };
      emitReceipt(receipt, flags.out);
      process.exit(1);
    }

    const steps = [];
    const pushStep = (step, r, ok, summary = null) => {
      const entry = {
        step,
        argv: r.entry.argv,
        exit_code: r.entry.exit_code,
        ok,
        duration_ms: r.entry.duration_ms,
      };
      if (r.entry.spawn_error) entry.spawn_error = r.entry.spawn_error;
      if (summary !== null) entry.summary = summary;
      if (!ok && !r.parsed) {
        entry.stderr_excerpt = String(r.stderr || r.stdout || "").trim().slice(0, 500);
      }
      steps.push(entry);
    };

    const openArgs = ["open", target, "--platform", platform];
    if (flags.device) openArgs.push("--device", flags.device);
    openArgs.push("--session", session, "--json");
    const open = run(openArgs);
    const openOk = open.entry.exit_code === 0 && open.parsed?.success !== false;
    const initialNodes = Array.isArray(open.parsed?.data?.snapshot?.nodes)
      ? open.parsed.data.snapshot.nodes
      : [];
    pushStep("open", open, openOk, {
      device: open.parsed?.data?.device ?? null,
      platform: open.parsed?.data?.platform ?? null,
      initial_snapshot_nodes: openOk ? initialNodes.length : null,
    });

    const snap = run([
      "snapshot", "-i", "--platform", platform, "--session", session, "--json",
    ]);
    const snapNodes = Array.isArray(snap.parsed?.data?.nodes) ? snap.parsed.data.nodes : [];
    const snapOk = snap.entry.exit_code === 0 && snap.parsed?.success !== false;
    pushStep("snapshot", snap, snapOk, {
      nodes: snapOk ? snapNodes.length : null,
      truncated: snap.parsed?.data?.truncated ?? null,
    });

    const firstRef = initialNodes[0]?.ref ?? snapNodes[0]?.ref ?? null;
    const pressTarget = flags.press || (firstRef ? `@${firstRef}` : null);
    if (!pressTarget) {
      pushStep("press", { entry: { argv: [bin, "press"], exit_code: -1, duration_ms: 0 } }, false, {
        reason: "no press target (empty snapshot and no --press)",
      });
    } else {
      const press = run([
        "press", pressTarget, "--settle", "--platform", platform, "--session", session, "--json",
      ]);
      const pressOk = press.entry.exit_code === 0 && press.parsed?.success !== false;
      pushStep("press", press, pressOk, {
        target: pressTarget,
        message: press.parsed?.data?.message ?? null,
        settled: press.parsed?.data?.settle?.settled ?? null,
      });
    }

    const shot = run([
      "screenshot", screenshotPath, "--platform", platform, "--session", session, "--json",
    ]);
    const shotOk = shot.entry.exit_code === 0 && shot.parsed?.success !== false;
    let screenshot = null;
    if (shotOk && fs.existsSync(screenshotPath)) {
      const buf = fs.readFileSync(screenshotPath);
      const info = pngInfo(buf);
      screenshot = {
        file: flags.screenshot || screenshotPath,
        bytes: buf.length,
        sha256: sha256Hex(buf),
        png: Boolean(info),
        width: info?.width ?? null,
        height: info?.height ?? null,
      };
    }
    pushStep("screenshot", shot, shotOk && Boolean(screenshot?.png), {
      path: shot.parsed?.data?.path ?? screenshotPath,
      width: shot.parsed?.data?.width ?? null,
      height: shot.parsed?.data?.height ?? null,
    });

    const close = run(["close", "--platform", platform, "--session", session, "--json"]);
    const closeOk = close.entry.exit_code === 0 && close.parsed?.success !== false;
    pushStep("close", close, closeOk, {
      message: close.parsed?.data?.message ?? null,
    });

    const cleanup = cleanupFacts();
    const ok =
      steps.every((s) => s.ok) &&
      Boolean(screenshot?.png) &&
      cleanup.residual_lease === false;

    const receipt = { ...base, ok, doctor, steps, screenshot, cleanup };
    emitReceipt(receipt, flags.out);
    process.exit(ok ? 0 : 1);
  }

  // mode === "missing-device"
  const host = hostInfo();
  const deviceName = String(flags.device);
  const open = run([
    "open", target, "--platform", platform, "--device", deviceName,
    "--session", session, "--json",
  ]);
  const error = open.parsed?.error ?? null;
  const details = error?.details ?? null;
  const message = String(error?.message ?? open.stderr ?? open.stdout ?? "").trim();
  const namesDevice = message.includes(deviceName);
  const dispatched =
    details && typeof details.dispatched === "string" ? details.dispatched : null;
  const isFailure = open.entry.exit_code !== 0 && open.parsed?.success !== true;
  const cleanup = cleanupFacts();
  const ok =
    isFailure &&
    Boolean(error) &&
    error?.code === REQUIRED_MISSING_DEVICE_CODE &&
    namesDevice &&
    dispatched !== "yes" &&
    cleanup.residual_lease === false;

  const receipt = {
    schema: RECEIPT_SCHEMA,
    story: STORY_ID,
    scenario: flags.scenario || "A2",
    captured_at: nowIso(),
    host,
    agent_device: {
      bin,
      version: String(hostInfoVersion(bin, env) ?? ""),
      session,
    },
    request: {
      platform,
      target,
      device: deviceName,
      session,
    },
    open: {
      argv: open.entry.argv,
      exit_code: open.entry.exit_code,
      duration_ms: open.entry.duration_ms,
      ok: false,
      error: error
        ? {
            code: error.code ?? null,
            message: error.message ?? null,
            details: details ?? null,
          }
        : null,
      names_device: namesDevice,
      dispatched,
      raw_excerpt: error ? null : message.slice(0, 500),
    },
    cleanup,
    ok,
  };
  emitReceipt(receipt, flags.out);
  process.exit(ok ? 0 : 1);
}

function hostInfoVersion(bin, env) {
  const res = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 20000, env });
  if (res.status !== 0) return null;
  return String(res.stdout ?? "").trim().split("\n").pop() || null;
}

main();