#!/usr/bin/env node
// 把散落的 secrets/ssh-config.json 迁进 credential vault。
// 用法:
//   node scripts/import-ssh-config.mjs --config ~/finddata/secrets/ssh-config.json [--dry-run] [--keep-missing]
// 行为:
//   - privateKey 指向的私钥读出来以 ssh-key 入库；password 字段以 password 入库
//   - 条目 id = cred-<alias 归一化>；scope.hosts = [alias, host]；meta.user/port/source 记原值
//   - 私钥文件在本机找不到时：默认跳过并报出来（--keep-missing 则只登记元数据）

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultVaultDir, openVault } from "../lib/credential-vault.js";

function parseArgs(argv) {
  const out = {
    dryRun: false,
    keepMissing: false,
    config: null,
    // 迁移是「本机人类账号」在给自己的机器建库（引导期），默认身份就是当前 OS 用户。
    principal: process.env.FACET_CRED_PRINCIPAL ?? `user:${os.userInfo().username}`,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--keep-missing") out.keepMissing = true;
    else if (a === "--config") out.config = argv[++i];
    else if (a === "--principal") out.principal = argv[++i];
  }
  return out;
}

const expandHome = (p) => (p?.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);

const slug = (s) =>
  String(s)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");

function loadHosts(configPath) {
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
  // 支持三种形态：{hosts:{alias:spec}} / {alias:spec} / [ {alias, ...spec} ]
  if (raw && typeof raw === "object" && raw.hosts && typeof raw.hosts === "object") {
    return Object.entries(raw.hosts).map(([alias, spec]) => ({ alias, ...spec }));
  }
  if (Array.isArray(raw)) return raw.map((h) => ({ ...h, alias: h.alias ?? h.name ?? h.host }));
  return Object.entries(raw ?? {}).map(([alias, spec]) => ({ alias, ...(spec ?? {}) }));
}

export function importSshConfig({ configPath, vault, dryRun = false, keepMissing = false, principal = "migrate" }) {
  const hosts = loadHosts(configPath);
  const report = { config: configPath, total: hosts.length, imported: [], skipped: [], missingKeyFiles: [], failed: [] };

  for (const h of hosts) {
    const alias = h.alias ?? h.host;
    if (!alias) {
      report.failed.push({ alias: null, reason: "no_alias" });
      continue;
    }
    const id = `cred-${slug(alias)}`;
    const meta = {
      user: h.username ?? h.user ?? null,
      port: Number(h.port ?? 22),
      source: { config: configPath, alias },
      priority: h.priority ?? 1,
    };
    const scope = { hosts: [alias, h.host].filter(Boolean) };

    if (h.privateKey) {
      const keyPath = expandHome(h.privateKey);
      const keyId = `cred-${slug(path.basename(keyPath))}-${slug(alias)}`;
      if (!fs.existsSync(keyPath)) {
        if (!keepMissing) {
          report.missingKeyFiles.push({ alias, keyPath, id: keyId });
          report.skipped.push({ alias, id: keyId, reason: "key_file_missing" });
          continue;
        }
        report.missingKeyFiles.push({ alias, keyPath, id: keyId });
      }
      if (dryRun) {
        report.imported.push({ id: keyId, kind: "ssh-key", alias, scope, user: meta.user, dryRun: true });
        continue;
      }
      const secret = fs.existsSync(keyPath) ? fs.readFileSync(keyPath, "utf8") : "";
      const res = vault.put({
        id: keyId,
        kind: "ssh-key",
        label: `${alias} (${meta.user ?? "?"}) 私钥`,
        scope,
        owner: "ops",
        secret,
        meta: { ...meta, keyPath, hasSecret: Boolean(secret) },
        principal,
      });
      res.ok ? report.imported.push({ id: keyId, kind: "ssh-key", alias, user: meta.user }) : report.failed.push({ alias, id: keyId, reason: res.error });
      continue;
    }

    if (h.password) {
      if (dryRun) {
        report.imported.push({ id, kind: "password", alias, scope, user: meta.user, dryRun: true });
        continue;
      }
      const res = vault.put({
        id,
        kind: "password",
        label: `${alias} (${meta.user ?? "?"}) 口令`,
        scope,
        owner: "ops",
        secret: h.password,
        meta,
        principal,
      });
      res.ok ? report.imported.push({ id, kind: "password", alias, user: meta.user }) : report.failed.push({ alias, id, reason: res.error });
      continue;
    }

    report.skipped.push({ alias, id, reason: "neither_privateKey_nor_password" });
  }
  return report;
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
  const args = parseArgs(process.argv.slice(2));
  if (!args.config) {
    process.stderr.write("需要 --config <ssh-config.json>\n");
    process.exit(2);
  }
  const vault = openVault({ dir: defaultVaultDir(), logger: (e) => process.stderr.write(`${JSON.stringify(e)}\n`) });
  const report = importSshConfig({
    configPath: path.resolve(expandHome(args.config)),
    vault,
    dryRun: args.dryRun,
    keepMissing: args.keepMissing,
    principal: args.principal,
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(report.failed.length ? 1 : 0);
}
