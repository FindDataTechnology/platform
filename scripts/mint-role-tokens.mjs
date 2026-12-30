#!/usr/bin/env node
// ── 铸岗位独立记忆令牌（openspec: tide-role-memory-scope 1.3）────────────────
//
// 七岗位共用一枚令牌 = pack member 隔离形同虚设。本脚本按 memory-scopes.json 的
// role → project 映射，给每个岗位铸一枚 deployment 令牌（fd-memory
// `token mint --kind deployment --namespace d/<pack>/<agent>`），写进
// ~/.facet/role-tokens.json（0600，不进仓；TIDE_ROLE_TOKENS_PATH 可覆盖）。
//
// 幂等：已有令牌原样保留，二次运行不铸不改（文件字节不动）。runner 侧读取与
// 回落链在 scripts/tide-run-backlog.mjs（loadRoleTokens / resolveRoleToken）——
// 两侧同一份，不在这里写第二套。
//
// Usage:
//   node scripts/mint-role-tokens.mjs [--bin <fd-memory 可执行>] [--dry-run]
//   FD_MEMORY_BIN 覆盖 --bin（默认 `yongyi`，即 fd-memory 的 CLI 名）
//
// 不连真 server 的断言（幂等 + 计划面）由 lib/memory-scope.test.mjs 覆盖；
// 真令牌真 server 的连接断言归 3.1。
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadScopeMap } from "../lib/memory-scope.js";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { ROLE_TOKENS_FILE, loadRoleTokens, roleTokensPath } from "./tide-run-backlog.mjs";

/** 哪些岗位还缺令牌（纯函数）：mint 缺的、keep 已有的，各自按映射表顺序。 */
export function planRoleMints({ map, existing }) {
  const mint = [];
  const keep = [];
  for (const [role, entry] of Object.entries(map?.roles ?? {})) {
    const project = typeof entry?.project === "string" ? entry.project : null;
    if (!project) continue; // 没映射到 member project 的岗位铸不出隔离令牌
    const token = existing?.roles?.[role]?.token;
    if (typeof token === "string" && token.trim()) keep.push(role);
    else mint.push({ role, project });
  }
  return { mint, keep };
}

/**
 * 把铸造结果并进令牌文档（纯函数）。existing 条目原样保留——幂等的载体。
 * @param {(role: string, project: string) => string} mintFn 铸一枚返回 token（可注入，测试不 spawn）
 */
export function applyRoleMints({ plan, existing, mintFn, now = () => new Date().toISOString() }) {
  const doc = {
    note: `${ROLE_TOKENS_FILE} — 岗位独立记忆令牌（tide-role-memory-scope 1.3，node scripts/mint-role-tokens.mjs 铸）。不进仓。`,
    pack: existing?.pack ?? "tide-coding-roles",
    roles: { ...(existing?.roles ?? {}) },
  };
  const minted = [];
  for (const { role, project } of plan.mint) {
    const token = mintFn(role, project);
    if (typeof token !== "string" || !token.trim()) throw new Error(`mint ${role}: empty token returned`);
    doc.roles[role] = { project, token: token.trim(), mintedAt: now() };
    minted.push(role);
  }
  return { doc, minted };
}

/**
 * 脚本主体（exec 可注入：测试用假 exec，不 spawn 真 fd-memory）。
 * @returns {{code: number, minted: string[], kept: string[]}}
 */
export function runMintRoleTokens({ argv = [], env = process.env, exec = execFileSync, map = loadScopeMap() } = {}) {
  if (!map) throw new Error("memory-scopes.json 缺位——先补岗位↔project 映射");
  const i = argv.indexOf("--bin");
  const bin = i !== -1 && argv[i + 1] ? argv[i + 1] : env.FD_MEMORY_BIN || "yongyi";
  const dryRun = argv.includes("--dry-run");
  const existing = loadRoleTokens({ env });
  const plan = planRoleMints({ map, existing });
  const mintFn = (role, project) => {
    const out = exec(bin, ["token", "mint", "--kind", "deployment", "--namespace", project, "--label", `tide-${role}`], {
      encoding: "utf8",
      env: { ...env, FD_MEMORY_PEPPER: env.FD_MEMORY_PEPPER ?? "" },
    });
    const doc = JSON.parse(String(out));
    return doc.token;
  };
  if (dryRun || plan.mint.length === 0) {
    return { code: 0, minted: [], kept: plan.keep, planned: plan.mint.map((m) => m.role) };
  }
  const { doc, minted } = applyRoleMints({ plan, existing, mintFn });
  const file = roleTokensPath(env);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  return { code: 0, minted, kept: plan.keep, planned: [] };
}

const isOwnEntry = /[\\/]mint-role-tokens\.mjs$/.test(fileURLToPath(import.meta.url));
if (isOwnEntry && isEntrypoint(import.meta.url)) {
  try {
    const res = runMintRoleTokens({ argv: process.argv.slice(2) });
    if (res.planned.length > 0) {
      console.log(`[mint-role-tokens] --dry-run：待铸 ${res.planned.length} 个岗位（保留 ${res.kept.length}）：${res.planned.join(", ")}`);
    } else if (res.minted.length === 0) {
      console.log(`[mint-role-tokens] 无事可做：${res.kept.length} 个岗位已有令牌（幂等，不改）`);
    } else {
      console.log(`[mint-role-tokens] 铸 ${res.minted.length} 枚（保留 ${res.kept.length} 枚）：${res.minted.join(", ")} → ${roleTokensPath()}`);
    }
  } catch (err) {
    console.error(`mint-role-tokens: ${err?.message ?? err}`);
    process.exit(1);
  }
}
