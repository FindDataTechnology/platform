// 沙箱内的最小 harness 执行体：把「一条 prompt」真正交给一个命令跑完。
//
// 为什么不用 ACP 客户端：ACP/dsh 的会话体需要 composition（私有 home、skills、MCP 行、
// 凭证），那是 runner 侧的职责，不属于「沙箱里跑一轮」这一层。这一层只需要一个契约：
//   stdin 收到 prompt  →  stdout 出文本  →  退出码表达成败
// `claude -p`、`codex exec`、任何 print-mode CLI 都符合它，镜像里有什么就用什么。
// 这不是假装接了 harness：命令没配就是 execReady=false，/turn 仍答 501，不伪造成功。
//
// 只依赖 node 标准库（沙箱底座用的是 base-runtime / node 镜像）。
import { spawn as nodeSpawn } from "node:child_process";

const STDERR_CAP = 8 * 1024;

const fail = (code, message, detail) => Object.assign(new Error(message), { code, detail });

/**
 * @param {object} opts
 * @param {string} opts.command        可执行文件（如 "claude"）
 * @param {string[]} [opts.args]       固定参数（如 ["-p"]）
 * @param {object} [opts.env]          追加环境变量（凭证在这里进，不进 argv）
 * @param {string} [opts.cwd]
 * @param {number} [opts.timeoutMs]    单轮预算
 * @param {number} [opts.killGraceMs]  SIGTERM → SIGKILL 之间
 * @param {Function} [opts.spawnImpl]  测试注入
 */
export function createExecHarness({
  command,
  args = [],
  env = {},
  cwd = process.cwd(),
  timeoutMs = 180_000,
  killGraceMs = 5_000,
  log = console,
  spawnImpl = nodeSpawn,
} = {}) {
  if (!command || typeof command !== "string") throw fail("NO_COMMAND", "exec harness 需要 command");
  const argv = [command, ...(Array.isArray(args) ? args : [])];

  const describe = () => ({ command, args: Array.isArray(args) ? [...args] : [], cwd, timeoutMs, execReady: true });

  function run({ input, signal, timeoutOverrideMs = null, envContext = null } = {}) {
    const budget = Number(timeoutOverrideMs) > 0 ? Number(timeoutOverrideMs) : timeoutMs;
    const startedAt = Date.now();
    // 部署给的 env 值支持 `${name}` 占位，由**本次轮次**的上下文（如绑定会话的授信 grant）
    // 填上。占位解不出值时宁可失败，也不能把字面量 `${grant}` 当凭证发出去。
    const extraEnv = {};
    const ctx = envContext ?? {};
    for (const [k, v] of Object.entries(env)) {
      const m = /^\$\{([A-Za-z0-9_]+)\}$/.exec(String(v));
      if (!m) {
        extraEnv[k] = v;
        continue;
      }
      const got = ctx[m[1]];
      if (typeof got !== "string" || !got.length) {
        return Promise.reject(fail("ENV_CONTEXT_MISSING", `环境变量 ${k} 引用了未提供的 ${m[1]}（本会话没有绑定授信？）`));
      }
      extraEnv[k] = got;
    }
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawnImpl(command, argv.slice(1), {
          cwd,
          env: { ...process.env, ...extraEnv },
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (e) {
        reject(fail("SPAWN_FAILED", `harness 起不来（${command}）：${e?.message ?? e}`));
        return;
      }
      let stdout = "";
      let stderr = "";
      let settled = false;
      let killedBy = null;
      let killTimer = null;

      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(budgetTimer);
        if (killTimer) clearTimeout(killTimer);
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
        fn(arg);
      };

      const kill = (why) => {
        if (settled || killedBy) return;
        killedBy = why;
        try {
          child.kill("SIGTERM");
        } catch { /* already gone */ }
        killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch { /* already gone */ }
        }, Math.max(1, killGraceMs));
        killTimer.unref?.();
      };

      const budgetTimer = setTimeout(() => kill("timeout"), Math.max(1, budget));
      budgetTimer.unref?.();

      const onAbort = () => kill("abort");
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }

      child.stdout?.on("data", (c) => {
        stdout += c.toString("utf8");
      });
      child.stderr?.on("data", (c) => {
        stderr = (stderr + c.toString("utf8")).slice(-STDERR_CAP);
      });
      child.on("error", (e) => finish(reject, fail("SPAWN_FAILED", `harness 进程错误：${e?.message ?? e}`)));
      child.on("close", (code, sig) => {
        const durationMs = Date.now() - startedAt;
        if (killedBy === "abort") {
          finish(reject, fail("TURN_ABORTED", "轮次被调用方中止", { durationMs }));
          return;
        }
        if (killedBy === "timeout") {
          finish(reject, fail("HARNESS_TIMEOUT", `轮次超过预算 ${budget}ms 被停止`, { durationMs, stderrTail: stderr }));
          return;
        }
        const text = stdout.trim();
        if (code !== 0) {
          finish(reject, fail("HARNESS_FAILED", `harness 退出码 ${code ?? sig}：${stderr.trim().slice(0, 400) || "无 stderr"}`, { exitCode: code, signal: sig, stderrTail: stderr, durationMs }));
          return;
        }
        if (!text) {
          // 空输出是失败而不是「空回答」：把空当成功会金融到账单与对话里（空轮次事故）。
          finish(reject, fail("HARNESS_EMPTY", "harness 正常退出但没有输出", { durationMs, stderrTail: stderr }));
          return;
        }
        // usage 未知就是 null（不伪造成 0）：命令式 harness 不报 token。
        finish(resolve, { text, usage: null, exitCode: 0, durationMs });
      });

      try {
        child.stdin?.end(String(input ?? ""), "utf8");
      } catch (e) {
        finish(reject, fail("SPAWN_FAILED", `写入 harness stdin 失败：${e?.message ?? e}`));
      }
      log?.log?.(`[session-plane] exec harness 起轮：${argv.join(" ")}（预算 ${budget}ms）`);
    });
  }

  return { describe, run, command, args: describe().args };
}
