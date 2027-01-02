#!/usr/bin/env node
// facet cred —— credential ability 的唯一读面。
// 任何会话/节点要用凭据都走这里，不再翻 ~/.ssh 或 secrets/*.json。

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  openVault,
  defaultVaultDir,
  vaultStatus,
  resolvePrincipal,
  sessionHint,
  ENTRY_KINDS,
} from "../../lib/credential-vault.js";

const USAGE = `usage: facet cred <ls|get|resolve|env|ssh|set|rotate|rm|audit|doctor|init> [options]

  ls [--for-host <h>] [--project <p>] [--space <s>] [--json]
       只列元数据（id/kind/label/scope/rotatedAt），永不输出明文
  get <id> [--reveal] [--json]
       默认遮罩；--reveal 需 credential.read 且条目 scope 命中
  resolve <host> [--json]
       按主机反查该用哪条凭据（给 id/user/port/candidates）
  env <id> [--name VAR] [--json] [--style sh|cmd]
       打印 export VAR='<value>'，给启动脚本 eval 用（明文只活一瞬）
  ssh <host> [--as <user>] -- <remote command...>
       解析凭据 → 临时私钥(0600) → 起 ssh → 退出即清理
  set <id> --kind <k> [--label <l>] [--host <h,..>] [--project <p,..>]
           [--space <s,..>] [--user <u>] [--port <n>] [--file <path> | --stdin]
  rotate <id> (--file <path> | --stdin)
  rm <id>
  audit [--path <p> ...] [--json]
  doctor [--json]
       报运行时/身份/策略来源/条目数；缺运行时退出码 3
  init
       建空 vault + 主密钥（装能力的最后一步，不写任何凭据）

  写操作（set/rotate/rm）只给本机人类 owner。agent 会话要写必须显式
  --as-owner <本机用户名>，会以 owner 身份执行并在审计里记 escalatedBy。

env: FACET_CRED_DIR / FACET_CRED_KEY_FILE / FACET_CRED_PRINCIPAL / FACET_CRED_POLICY
     FACET_RBAC_POLICIES_FILE / FACET_AGENT_ID / TIDE_SLOT_ID / FACET_SLOT_ID`;

function parse(argv) {
  const out = { _: [], flags: {}, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out.rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out.flags[key] = true;
      else {
        out.flags[key] = next;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

const csv = (v) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);
const osUser = () => {
  try {
    return os.userInfo().username;
  } catch {
    return "owner";
  }
};

// 写操作只给本机人类 owner；agent 会话要写必须 --as-owner <本机用户名>（审计记 escalatedBy）。
const WRITE_VERBS = new Set(["set", "rotate", "rm"]);

function readSecret(flags) {
  if (flags.file) return fs.readFileSync(path.resolve(String(flags.file)), "utf8");
  if (flags.stdin) return fs.readFileSync(0, "utf8");
  return null;
}

export async function runCredCommand(argv, { env = process.env, out = process.stdout, err = process.stderr } = {}) {
  const { _, flags } = parse(argv);
  const verb = _[0];
  // 审计默认落 <凭据目录>/audit.log（追加写、0600）：不配置也必须留痕，不能被"忘了设环境变量"关掉。
  // 需要改位置用 FACET_CRED_AUDIT_LOG；显式 FACET_CRED_AUDIT_LOG=off 才关。
  const auditLog =
    env.FACET_CRED_AUDIT_LOG === "off"
      ? null
      : env.FACET_CRED_AUDIT_LOG || path.join(defaultVaultDir(env), "audit.log");
  const logger = (e) => {
    if (auditLog) {
      try {
        fs.appendFileSync(auditLog, `${JSON.stringify({ at: new Date().toISOString(), ...e })}\n`, { mode: 0o600 });
      } catch {
        /* 审计写失败（如目标目录还没建）不阻断读面；--verbose 才回显 */
        if (flags.verbose) err.write(`${JSON.stringify(e)}\n`);
      }
      return;
    }
    if (flags.verbose) err.write(`${JSON.stringify(e)}\n`);
  };
  const json = Boolean(flags.json);
  const emit = (obj) => out.write(json ? `${JSON.stringify(obj, null, 2)}\n` : renderText(obj));

  if (!verb || flags.help) {
    out.write(`${USAGE}\n`);
    return 0;
  }

  // 身份：显式 > agent 会话标记 > 本机人类账号。agent 不能默认借用 owner 全权。
  const identity = resolvePrincipal({ env, explicit: flags.principal ?? null });
  let principal = identity.principal;
  let escalatedBy = null;
  if (flags["as-owner"]) {
    const owner = String(flags["as-owner"]);
    if (owner !== osUser()) {
      err.write(`--as-owner 只能代本机 owner 执行：本机是 ${osUser()}，不是 ${owner}\n`);
      return 2;
    }
    if (!WRITE_VERBS.has(verb)) {
      err.write("--as-owner 只用于写操作（set/rotate/rm）；读操作请用真实身份\n");
      return 2;
    }
    escalatedBy = identity.principal;
    principal = `user:${owner}`;
  }

  // 缺运行时的机器必须显式报错，不许静默退化成翻文件。
  const status = vaultStatus({ dir: defaultVaultDir(env), env });
  if (!status.present && verb !== "doctor" && verb !== "init" && !WRITE_VERBS.has(verb)) {
    const hint = `先装能力：bash scripts/install-cred-runtime.sh（建空 vault + facet-cred 入口），不要绕过能力去翻 ~/.ssh 或 secrets/*.json`;
    if (json) emit({ ok: false, error: { code: "CRED_RUNTIME_MISSING", message: status.dir, hint } });
    else out.write(`error: CRED_RUNTIME_MISSING ${status.dir}\n${hint}\n`);
    return 3;
  }

  const vault = WRITE_VERBS.has(verb) || status.present ? openVault({ dir: defaultVaultDir(env), env, logger, create: WRITE_VERBS.has(verb) }) : null;
  if (escalatedBy) {
    logger({ event: "cred.escalation", principal, escalatedBy, verb, sessionId: sessionHint(env) });
  }

  switch (verb) {
    case "init": {
      // 装能力的最后一步：建目录 + 主密钥 + 空 vault（0700/0600），不写任何凭据。
      const existing = vaultStatus({ dir: defaultVaultDir(env), env });
      if (existing.present) {
        out.write(`already initialized: ${existing.file} (${existing.entries} entries)\n`);
        return 0;
      }
      const created = openVault({ dir: defaultVaultDir(env), env, logger, create: true });
      if (!fs.existsSync(created.file)) {
        fs.writeFileSync(created.file, `${JSON.stringify({ schema: "credential-vault/1", entries: [] }, null, 2)}\n`, {
          mode: 0o600,
        });
        try {
          fs.chmodSync(created.file, 0o600);
        } catch {
          /* windows 忽略 */
        }
      }
      out.write(`initialized ${created.dir}\n`);
      return 0;
    }
    case "doctor": {
      const report = {
        ok: status.present,
        runtime: status.present ? "present" : "missing",
        dir: status.dir,
        vault: status.file,
        entries: status.entries,
        masterKey: status.keyPresent ? "present" : "missing",
        principal: identity.principal,
        principalSource: identity.source,
        policySource: status.policySource,
        policies: status.policyCount,
        mode: status.policySource ? "enforce" : "bootstrap-owner",
        sessionId: sessionHint(env),
        hint: status.present ? null : "bash scripts/install-cred-runtime.sh",
      };
      if (json) {
        emit(report);
      } else {
        out.write(`runtime       ${report.runtime}${report.ok ? "" : ` (${report.hint})`}\n`);
        out.write(`vault         ${report.vault} (${report.entries} entries, key ${report.masterKey})\n`);
        out.write(`principal     ${report.principal} ← ${report.principalSource}\n`);
        out.write(`policy        ${report.policySource ?? "(none · 引导期本机 owner)"} → ${report.mode}\n`);
      }
      return report.ok ? 0 : 3;
    }
    case "ls": {
      const res = vault.list({ principal, host: flags["for-host"], project: flags.project, space: flags.space });
      if (!res.ok) return fail(res, json, out);
      if (json) return emit(res), 0;
      if (res.entries.length === 0) {
        out.write("no credentials\n");
        return 0;
      }
      out.write("id\tkind\tuser\tscope\trotatedAt\n");
      for (const e of res.entries) {
        out.write(`${e.id}\t${e.kind}\t${e.meta?.user ?? "-"}\t${scopeText(e)}\t${e.rotatedAt}\n`);
      }
      return 0;
    }

    case "get": {
      const id = _[1];
      if (!id) return usage(out);
      const res = vault.reveal({ id, principal, host: flags.host });
      if (!res.ok) return fail(res, json, out);
      if (json) return emit(res), 0;
      out.write(flags.reveal ? `${res.secret}\n` : `${mask(res.secret)}\n`);
      return 0;
    }

    case "resolve": {
      const host = _[1] ?? flags.host;
      if (!host) return usage(out);
      const res = vault.resolve({ host, principal });
      if (!res.ok) return fail(res, json, out);
      if (json) return emit(res), 0;
      out.write(`${host} → ${res.credentialId} (${res.kind}, user=${res.user ?? "?"}, port=${res.port})\n`);
      if (res.candidates.length > 1) out.write(`candidates: ${res.candidates.join(", ")}\n`);
      return 0;
    }

    // `facet cred env <id> [--name VAR] [--style sh|cmd]` → 打印一行给启动脚本求值：
    //   sh : export VAR='<value>'   → eval "$(facet cred env …)"
    //   cmd: set "VAR=<value>"      → for /f "delims=" %%i in ('…') do %%i
    // 明文只在进程环境里存在一瞬，磁盘上不再有第二份。
    case "env": {
      const id = _[1];
      if (!id) return usage(out);
      const res = vault.reveal({ id, principal, host: flags.host });
      if (!res.ok) return fail(res, json, out);
      const name = flags.name ?? (res.entry.meta?.envName || "FACET_WORK_STORE_URL");
      if (json) return emit({ ...res.entry, envName: name }), 0;
      const value = String(res.secret).replace(/\r?\n+$/, "");
      if (flags.style === "cmd") {
        // cmd 里只用 `set "K=V"`；值里不能有未转义的 " 与 %（前者会截断，后者会被展开）
        const safe = value.replace(/"/g, '\u0022').replace(/%/g, "%%");
        out.write(`set "${name}=${safe}"\r\n`);
        return 0;
      }
      const quoted = `'${value.replace(/'/g, `'\\''`)}'`;
      out.write(`export ${name}=${quoted}\n`);
      return 0;
    }

    case "ssh": {
      const host = _[1];
      if (!host) return usage(out);
      const resolved = vault.resolve({ host, principal });
      if (!resolved.ok) return fail(resolved, json, out);
      const mat = vault.materialize({ id: resolved.credentialId, principal, host });
      if (!mat.ok) return fail(mat, json, out);
      const args = ["-i", mat.path, "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=accept-new"];
      const asUser = flags.as ?? resolved.user;
      if (resolved.port && resolved.port !== 22) args.push("-p", String(resolved.port));
      args.push(asUser ? `${asUser}@${host}` : host);
      args.push(...(parse(argv).rest.length ? parse(argv).rest : ["hostname"]));
      const code = await new Promise((resolve) => {
        const child = spawn("ssh", args, { stdio: "inherit" });
        child.on("exit", (c) => resolve(c ?? 1));
        child.on("error", (e) => {
          err.write(`ssh spawn failed: ${e.message}\n`);
          resolve(1);
        });
      });
      mat.cleanup();
      return code;
    }

    case "set":
    case "rotate": {
      const id = _[1];
      if (!id) return usage(out);
      const secret = readSecret(flags);
      if (secret === null) {
        err.write("需要 --file <path> 或 --stdin 提供凭据内容\n");
        return 2;
      }
      const existing = vault.list({ principal }).entries?.find((e) => e.id === id);
      const kind = flags.kind ?? existing?.kind;
      if (!kind || !ENTRY_KINDS.includes(kind)) {
        err.write(`需要 --kind <${ENTRY_KINDS.join("|")}>\n`);
        return 2;
      }
      const res = vault.put({
        id,
        kind,
        label: flags.label ?? existing?.label,
        scope: {
          hosts: csv(flags.host),
          projects: csv(flags.project),
          spaces: csv(flags.space),
        },
        owner: flags.owner ?? undefined,
        secret: secret.trim(),
        meta: { user: flags.user ?? existing?.meta?.user, port: flags.port ? Number(flags.port) : existing?.meta?.port },
        principal,
      });
      if (!res.ok) return fail(res, json, out);
      out.write(`${verb === "rotate" ? "rotated" : "stored"} ${id} (${res.entry.kind})\n`);
      return 0;
    }

    case "rm": {
      const id = _[1];
      if (!id) return usage(out);
      const res = vault.remove({ id, principal });
      if (!res.ok) return fail(res, json, out);
      out.write(`removed ${id}\n`);
      return 0;
    }

    case "audit": {
      const paths = csv(flags.path);
      const res = vault.audit({ extraPaths: paths, principal });
      if (!res.ok) return fail(res, json, out);
      if (json) return emit(res), 0;
      out.write(`vault entries: ${res.vaultEntries}\n`);
      if (res.clean) out.write("no plaintext residue in checked paths\n");
      else for (const f of res.findings) out.write(`PLAINTEXT ${f.path} [${f.reasons.join(",")}]\n`);
      return res.clean ? 0 : 1;
    }

    default:
      return usage(out);
  }
}

function usage(out) {
  out.write(`${USAGE}\n`);
  return 2;
}

function fail(res, json, out) {
  if (json) out.write(`${JSON.stringify(res, null, 2)}\n`);
  else out.write(`error: ${res.error?.code ?? "CRED_ERROR"} ${res.error?.message ?? ""}\n`);
  return 1;
}

function mask(secret) {
  if (!secret) return "";
  // 遮罩只暴露长度量级，不回显任何原始字符（连首尾 4 位也不给：一段口令的首尾足以定位）
  return `******** (${String(secret).split("\n")[0].length} chars)`;
}

function scopeText(entry) {
  const s = entry.scope ?? {};
  const parts = [];
  if (s.hosts?.length) parts.push(`host:${s.hosts.join("|")}`);
  if (s.projects?.length) parts.push(`project:${s.projects.join("|")}`);
  if (s.spaces?.length) parts.push(`space:${s.spaces.join("|")}`);
  return parts.length ? parts.join(" ") : "*";
}

function renderText(obj) {
  return `${JSON.stringify(obj, null, 2)}\n`;
}

// facet.js 的 `facet cred` 早期拦截入口（同一 dispatch 风格：work / capability / ability）。
export async function credMain(argv, opts = {}) {
  return runCredCommand(argv, opts);
}

// 直接运行判定：Windows 上 new URL(...).pathname 会带前导斜杠并且分隔符是 /，
// 直接用它会永远判不等（脚本静默不执行）——统一用 fileURLToPath，win32 下忽略大小写。
function isDirectRun() {
  const self = fileURLToPath(import.meta.url);
  const argv1 = process.argv[1];
  if (!argv1) return false;
  const a = path.resolve(argv1);
  const b = path.resolve(self);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
const isMain = isDirectRun();
if (isMain) {
  const code = await runCredCommand(process.argv.slice(2));
  process.exit(code);
}
