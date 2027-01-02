#!/usr/bin/env node
// facet cred —— credential ability 的唯一读面。
// 任何会话/节点要用凭据都走这里，不再翻 ~/.ssh 或 secrets/*.json。

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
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
  decideCredential,
  loadPolicies,
  ENTRY_KINDS,
} from "../../lib/credential-vault.js";
import {
  generateNodeKeypair,
  createFleetMirror,
  pgMirrorStore,
  fingerprintOf,
} from "../../lib/credential-fleet-mirror.js";

const USAGE = `usage: facet cred <ls|get|resolve|env|ssh|set|rotate|rm|audit|doctor|init|mirror> [options]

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
  mirror init [--note <t>] [--hosts h1,h2]
       登记本节点能收哪些主机的凭据（不给 hosts 就只按 RBAC 裁决）
       生成节点密钥对（私钥只留本机）并把公钥登记进 fleet
  mirror status [--json]
  mirror push [--id <i,..>] [--dry-run] [--json]
       把本机凭据密文镜像给 RBAC 放行的节点（每条只包给可读的节点）
  mirror pull [--id <i,..>] [--dry-run] [--json]
       把镜像给本节点的条目录回本机 vault（用本机私钥解包裹）

  写操作（set/rotate/rm）与 mirror push/pull 只给本机人类 owner。agent 会话要动
  必须显式 --as-owner <本机用户名>，会以 owner 身份执行并在审计里记 escalatedBy。

env: FACET_CRED_DIR / FACET_CRED_KEY_FILE / FACET_CRED_PRINCIPAL / FACET_CRED_POLICY
     FACET_RBAC_POLICIES_FILE / FACET_AGENT_ID / TIDE_SLOT_ID / FACET_SLOT_ID
     FACET_NODE_ID / FACET_CRED_NODE_KEY / FACET_CRED_MIRROR_URL / FACET_CRED_PG_ROOT`;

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

// ── 机队镜像的本地件：节点密钥对（私钥只在本机文件里，不落库、不过网） ──
function nodeKeyFile(env) {
  return env.FACET_CRED_NODE_KEY
    ? path.resolve(env.FACET_CRED_NODE_KEY)
    : path.join(defaultVaultDir(env), "node-key.json");
}

function loadNodeKeys(env) {
  const file = nodeKeyFile(env);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed.privateKeyPem || !parsed.publicKeyPem) return null;
    return { ...parsed, file, fingerprint: parsed.fingerprint ?? fingerprintOf(parsed.publicKeyPem) };
  } catch {
    return null;
  }
}

function saveNodeKeys(env, keys) {
  const file = nodeKeyFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const body = { schema: "credential-node-key/1", createdAt: new Date().toISOString(), ...keys };
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* windows 忽略 */
  }
  return file;
}

function nodeIdOf(env) {
  const explicit = String(env.FACET_NODE_ID ?? "").trim();
  if (explicit) return explicit;
  try {
    return os.hostname().toLowerCase();
  } catch {
    return "unknown-node";
  }
}

/** pg 从哪个 node_modules 解析：装在外面的运行时（~/.facet/runtime）自己没有依赖，要显式给根。 */
function resolvePg(env) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const bases = [
    env.FACET_CRED_PG_ROOT ? path.join(env.FACET_CRED_PG_ROOT, "package.json") : null,
    path.join(repoRoot, "package.json"),
    env.FACET_HOME ? path.join(env.FACET_HOME, "package.json") : null,
    path.join(process.cwd(), "package.json"),
  ].filter(Boolean);
  for (const base of bases) {
    try {
      return createRequire(base)("pg");
    } catch {
      /* 换下一个 */
    }
  }
  return null;
}

/** 镜像库地址：显式 env > 工作账本 env > vault 里的 cred-fleet-store。 */
async function mirrorUrl(env, vault, ownerPrincipal) {
  const explicit = [env.FACET_CRED_MIRROR_URL, env.FACET_WORK_STORE_URL].find((v) => typeof v === "string" && v.trim());
  if (explicit) return explicit.trim();
  if (!vault) return null;
  const got = vault.reveal({ id: "cred-fleet-store", principal: ownerPrincipal, audit: false });
  return got.ok ? got.secret.trim() : null;
}

async function openMirror({ env, vault, ownerPrincipal, out, err, json }) {
  const keys = loadNodeKeys(env);
  const url = await mirrorUrl(env, vault, ownerPrincipal);
  if (!url) {
    const hint = "设置 FACET_CRED_MIRROR_URL（fleet PG 连接串），或在 vault 里放 cred-fleet-store";
    if (json) out.write(`${JSON.stringify({ ok: false, error: { code: "CRED_MIRROR_NO_URL", hint } }, null, 2)}\n`);
    else err.write(`error: CRED_MIRROR_NO_URL ${hint}\n`);
    return { error: 3 };
  }
  const pg = resolvePg(env);
  if (!pg) {
    const hint = "把 FACET_CRED_PG_ROOT 指向装了 pg 的目录（如 C:/facet），或在仓库里跑";
    if (json) out.write(`${JSON.stringify({ ok: false, error: { code: "CRED_MIRROR_PG_UNAVAILABLE", hint } }, null, 2)}\n`);
    else err.write(`error: CRED_MIRROR_PG_UNAVAILABLE ${hint}\n`);
    return { error: 3 };
  }
  // 明确不走 TLS：fleet PG 的 pg_hba 对 TLS/非 TLS 两种连接映射到不同角色（TLS→fleetwork、
  // 非 TLS→平台 owner），走哪条决定能不能用 credential_ability schema。显式固定一条，
  // 避免"同一台机器不同 pg 版本默认值不同"造成飘忽的权限（2027-01-02 实测过这种飘忽）。
  const pool = new pg.Pool({ connectionString: url, max: 2, ssl: false });
  const store = pgMirrorStore({ query: (sql, params) => pool.query(sql, params) });
  const policies = loadPolicies(env);
  const mirror = createFleetMirror({
    store,
    vault,
    keys,
    nodeId: nodeIdOf(env),
    ownerPrincipal,
    decide: (request) => decideCredential(request, { env, policies }),
  });
  return { mirror, pool, close: () => pool.end().catch(() => {}) };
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
  const sub = _[1];
  const ownerVerb = WRITE_VERBS.has(verb) || (verb === "mirror" && (sub === "push" || sub === "pull"));
  if (flags["as-owner"]) {
    const owner = String(flags["as-owner"]);
    if (owner !== osUser()) {
      err.write(`--as-owner 只能代本机 owner 执行：本机是 ${osUser()}，不是 ${owner}\n`);
      return 2;
    }
    if (!ownerVerb) {
      err.write("--as-owner 只用于写操作（set/rotate/rm）与 mirror push/pull；读操作请用真实身份\n");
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

    case "mirror": {
      if (!sub) return usage(out);
      const ownerPrincipal = `user:${osUser()}`;
      const needOwner = sub === "push" || sub === "pull";
      if (needOwner && identity.kind === "agent" && !escalatedBy) {
        err.write(
          "mirror push/pull 会读明文 / 写回本机 vault，只给本机人类 owner：agent 会话请加 --as-owner <本机用户名>\n",
        );
        return 2;
      }
      if (sub === "init") {
        const existing = loadNodeKeys(env);
        if (existing) {
          // 密钥已在：幂等——只补登记，不换钥匙（换钥匙会让别的节点已包好的行全解不开）
          const opened = await openMirror({ env, vault, ownerPrincipal, out, err, json });
          if (opened.error) return opened.error;
          try {
            const reg = await opened.mirror.register({
              note: flags.note ?? existing.note ?? null,
              hosts: flags.hosts ? csv(flags.hosts) : null,
            });
            if (json) emit({ ok: true, reused: true, ...reg, keyFile: existing.file });
            else out.write(`node registered: ${reg.nodeId} (${reg.fingerprint}, key reused)\n`);
            return 0;
          } catch (e) {
            return mirrorFail(e, json, out, err);
          } finally {
            await opened.close();
          }
        }
        const created = generateNodeKeypair();
        const file = saveNodeKeys(env, created);
        logger({ event: "cred.mirror.keygen", principal, nodeId: nodeIdOf(env), fingerprint: created.fingerprint });
        const opened = await openMirror({ env, vault, ownerPrincipal, out, err, json });
        if (opened.error) {
          out.write(`node key written: ${file} (${created.fingerprint})；登记失败，稍后跑 mirror status 复查\n`);
          return opened.error;
        }
        try {
          const reg = await opened.mirror.register({ note: flags.note ?? null, hosts: flags.hosts ? csv(flags.hosts) : [] });
          logger({ event: "cred.mirror.register", principal, nodeId: reg.nodeId, fingerprint: reg.fingerprint });
          if (json) emit({ ok: true, ...reg, keyFile: file });
          else out.write(`node registered: ${reg.nodeId} (${reg.fingerprint})\nkey file: ${file}\n`);
          return 0;
        } catch (e) {
          return mirrorFail(e, json, out, err);
        } finally {
          await opened.close();
        }
      }
      let opened;
      try {
        opened = await openMirror({ env, vault, ownerPrincipal, out, err, json });
      } catch (e) {
        return mirrorFail(e, json, out, err);
      }
      if (opened.error) return opened.error;
      try {
        if (sub === "status") {
          const st = await opened.mirror.status();
          if (json) return emit(st), 0;
          out.write(`node          ${st.nodeId} (registered: ${st.registered ? "yes" : "no"})\n`);
          out.write(`mirror store  ${st.schemaOk ? "ok (credential_ability schema 可读写)" : `unavailable: ${st.schemaError ?? "?"}`}\n`);
          out.write(`fingerprint   ${st.fingerprint ?? "(no key)"}\n`);
          out.write(`fleet nodes   ${st.nodes.length}: ${st.nodes.map((n) => n.nodeId).join(", ") || "-"}\n`);
          out.write(`mirrored here ${st.mirroredForMe}\n`);
          for (const r of st.mirrors) out.write(`  ${r.credId} r${r.revision} ${r.kind} ← ${r.sourceNode}\n`);
          return st.registered ? 0 : 1;
        }
        if (sub === "push") {
          const res = await opened.mirror.push({ ids: csv(flags.id), dryRun: Boolean(flags["dry-run"]) });
          if (json) return emit(res), res.ok ? 0 : 1;
          if (!res.ok) return fail(res, json, out);
          for (const p of res.pushed) out.write(`pushed ${p.id} r${p.revision} → ${p.targets.join(", ")}\n`);
          for (const s of res.skipped) out.write(`skipped ${s.id}: ${s.reason}\n`);
          out.write(`${flags["dry-run"] ? "(dry-run) " : ""}pushed ${res.pushed.length}, skipped ${res.skipped.length}\n`);
          return 0;
        }
        if (sub === "pull") {
          const res = await opened.mirror.pull({ ids: csv(flags.id), dryRun: Boolean(flags["dry-run"]) });
          if (json) return emit(res), res.ok ? 0 : 1;
          for (const r of res.restored) out.write(`restored ${r.id} r${r.revision}${r.dryRun ? " (dry-run)" : ""}\n`);
          for (const f of res.failed) out.write(`failed ${f.id}: ${f.reason}\n`);
          out.write(`restored ${res.restored.length}, failed ${res.failed.length}\n`);
          return res.ok ? 0 : 1;
        }
        return usage(out);
      } catch (e) {
        return mirrorFail(e, json, out, err);
      } finally {
        await opened.close();
      }
    }

    default:
      return usage(out);
  }
}

/** 镜像库不可达时给人话，不把 pg 的栈甩到脸上。 */
function mirrorFail(error, json, out, err) {
  const code = error?.code === "ECONNREFUSED" || error?.code === "ENOTFOUND" || error?.code === "ETIMEDOUT"
    ? "CRED_MIRROR_UNREACHABLE"
    : error?.code ?? "CRED_MIRROR_ERROR";
  const payload = { ok: false, error: { code, message: error?.message ?? String(error), hint: "检查 FACET_CRED_MIRROR_URL 指向的 fleet PG 是否可达" } };
  if (json) out.write(`${JSON.stringify(payload, null, 2)}\n`);
  else err.write(`error: ${code} ${payload.error.message}\n${payload.error.hint}\n`);
  return 3;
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
// 还有一处更隐蔽的静默不执行：argv[1] 走的是调用路径，import.meta.url 已被 node 解析成
// realpath，两者在"经过符号链接的运行时目录"（macOS 的 /tmp→/private/tmp、Linux 的
// ~/.facet/runtime/current）上不相等 → isMain 为 false，命令什么都不做却退出码 0。
// 所以两边都先 realpath 再比。
function isDirectRun() {
  const self = fileURLToPath(import.meta.url);
  const argv1 = process.argv[1];
  if (!argv1) return false;
  const norm = (p) => {
    const abs = path.resolve(p);
    try {
      return fs.realpathSync(abs);
    } catch {
      return abs;
    }
  };
  const a = norm(argv1);
  const b = norm(self);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
const isMain = isDirectRun();
if (isMain) {
  const code = await runCredCommand(process.argv.slice(2));
  process.exit(code);
}
