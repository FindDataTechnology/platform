#!/usr/bin/env node
// execution-plane-decoupling A1 的**真实 harness** 实测探针（不是 fake agent）。
//
// 设计 §5 写明：fake agent 只做回归，最终证据必须来自真实 ACP harness。这个探针在
// 生产 pod 里跑：一个 claude-code-acp 进程（一个 pid），两个会话各自挂不同能力树，
// 各自问模型「你工作目录下的技能叫什么」——模型回答里的技能名就是「能力真的被
// harness 看到」的证据，而不是我们单方面声明「已挂载」。
//
//   node scripts/probe-acp-session-ability-live.mjs --home /tmp/sessprobe/home
//
// 输出最后一行是 JSON（live=true），evidence.md 直接引用它。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";
import { openSessionAbility, SESSION_ABILITY_FILE } from "../agent-runner/session-workspace.js";

const arg = (n, d = null) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const HOME = arg("home", "/tmp/sessprobe/home");
const HARNESS = arg("harness", "claude-code");
const COMMAND = arg("command", process.env.AGENT_RUNNER_ACP_COMMAND || "/opt/harness-acp/node_modules/.bin/claude-code-acp");
const TIMEOUT_MS = Number(arg("timeout", "240000"));
const RUN = Math.random().toString(36).slice(2, 8);
const log = { log: (...a) => console.error(...a), warn: (...a) => console.error(...a), error: console.error };

// 与 runner 同形：harness 的凭据/模型走 AGENT_RUNNER_ACP_ENV 这个 JSON 通道，
// 探针不自己拼一套（拼出来的环境就不是线上那套了）。
function harnessEnv() {
  const env = { ...process.env };
  const raw = process.env.AGENT_RUNNER_ACP_ENV;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") Object.assign(env, parsed);
    } catch {
      console.error("probe: AGENT_RUNNER_ACP_ENV is not JSON — harness runs on the inherited env");
    }
  }
  return env;
}

if (!existsSync(COMMAND)) {
  console.error(`probe: harness command not found: ${COMMAND}`);
  process.exit(3);
}

const CASES = {
  [`live-${RUN}-alpha`]: { skill: "probe-alpha", body: "# probe-alpha\n\n这个技能的暗号是 ALPHA-7731。", persona: "你是探针 A。" },
  [`live-${RUN}-beta`]: { skill: "probe-beta", body: "# probe-beta\n\n这个技能的暗号是 BETA-9924。", persona: "你是探针 B。" },
};

const entryFor = (sid) => ({
  name: `probe-${sid}`,
  metadata: { persona: CASES[sid].persona, skills: [`packs/probe/${CASES[sid].skill}`], mcpServers: [], workspace: { enabled: false } },
});
const contentsFor = (sid) => ({ [`packs/probe/${CASES[sid].skill}`]: CASES[sid].body });

const PROMPT = "只做一件事：列出你当前工作目录下 .claude/skills 里能看到的所有技能目录名，并把每个技能的正文里的暗号原样抄出来。用一行回答，格式：技能名=暗号。不要解释。";

const opened = new Map();
const adapter = new AcpHarnessAdapter({
  key: `probe-${RUN}`,
  log,
  spawnSpec: {
    command: COMMAND,
    args: [],
    cwd: path.join(HOME, "spawn"),
    env: harnessEnv(),
    sessionCwdProvider: async (sessionId) => {
      const a = openSessionAbility({ homeRoot: HOME, sessionId, entry: entryFor(sessionId), skillContents: contentsFor(sessionId), harnessName: HARNESS, log });
      opened.set(sessionId, a);
      return a.workspace;
    },
  },
});

function turnText(result) {
  if (!result) return "";
  if (typeof result === "string") return result;
  return String(result.text ?? result.output ?? JSON.stringify(result));
}

async function main() {
  mkdirSync(path.join(HOME, "spawn"), { recursive: true });
  await adapter.start();
  const pid = adapter.pid();
  if (!pid) throw new Error("adapter has no pid after start()");
  const out = { live: true, harness: HARNESS, command: COMMAND, run: RUN, pidAtStart: pid, sessions: [] };

  for (const sid of Object.keys(CASES)) {
    const openedHere = await (async () => {
      // provider 在 turn 内被调用；这里先物化一次拿到 digest/cwd 供记录
      const a = openSessionAbility({ homeRoot: HOME, sessionId: sid, entry: entryFor(sid), skillContents: contentsFor(sid), harnessName: HARNESS, log });
      opened.set(sid, a);
      return a;
    })();
    let text = "";
    const started = Date.now();
    // 上游 429/502 是常态化的平台问题（不是本 change 的判据）：退避重试三次，
    // 仍失败就把错误原样写进证据，不伪造成「模型看到了技能」。
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      text = "";
      try {
        const res = await adapter.turn(sid, PROMPT, {
          onDelta: (d) => { if (d?.text) text += d.text; },
          onEvent: () => {},
          hardCapMs: TIMEOUT_MS,
        });
        text = text || turnText(res);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || err);
        if (!/429|502|rate_limit|queue full|temporarily unavailable|Internal error/i.test(msg)) break;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 20_000 * attempt));
      }
    }
    if (lastErr) {
      out.sessions.push({ sessionId: sid, digest: openedHere.digest, cwd: openedHere.workspace, error: String(lastErr?.message || lastErr).slice(0, 400) });
      continue;
    }
    const skillsDir = path.join(openedHere.workspace, ".claude", "skills");
    const onDisk = existsSync(skillsDir) ? readdirSync(skillsDir).filter((n) => !n.startsWith(".")).sort() : [];
    const record = JSON.parse(readFileSync(path.join(openedHere.workspace, SESSION_ABILITY_FILE), "utf8"));
    out.sessions.push({
      sessionId: sid,
      digest: openedHere.digest,
      digestMatchesRecord: record.digest === openedHere.digest,
      cwd: openedHere.workspace,
      expectedSkill: CASES[sid].skill,
      skillsOnDisk: onDisk,
      modelSawExpectedSkill: text.includes(CASES[sid].skill),
      modelText: text.trim().slice(0, 400),
      elapsedMs: Date.now() - started,
    });
  }

  out.pidAtEnd = adapter.pid();
  out.samePid = out.pidAtStart === out.pidAtEnd;
  try { await adapter.stop?.(); } catch { /* best effort */ }
  try { adapter.kill?.(); } catch { /* best effort */ }

  if (out.sessions.length === 2) {
    const [a, b] = out.sessions;
    assert.ok(out.samePid, "the two sessions must share one harness process");
    assert.notEqual(a.digest, b.digest, "the two abilities must have different digests");
    assert.notEqual(a.cwd, b.cwd, "the two sessions must not share a workspace");
    if (a.error || b.error) {
      console.log(JSON.stringify(out, null, 2));
      console.error("probe: a turn errored — evidence recorded as-is (do not claim success)");
      process.exit(1);
    }
  }
  console.log(JSON.stringify(out, null, 2));
  const ok = out.samePid && out.sessions.length === 2 && out.sessions.every((s) => s.skillsOnDisk?.includes(s.expectedSkill));
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(`probe failed: ${err?.stack || err}`);
  process.exit(2);
});
