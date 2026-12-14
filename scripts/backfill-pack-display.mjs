#!/usr/bin/env node
// ── 显示字段回填（refocus-pack-detail-and-backfill-display 4.1/4.3）───────────
//
// 读一份**逐包审阅**的显示字段数据，合并进该包最新版本的 manifest，走市场自己的
// 发布路由发一个新版本（版本不可变 → 内容变更只能 v+1）。本脚本**不生成任何文案**：
// 数据文件里的文本是作者逐条审阅过的；缺审阅文件/未标 reviewed 的包一律跳过。
//
// 用法（默认 dry-run，只打印计划）：
//   FACET_COOKIE='<登录 cookie>' node scripts/backfill-pack-display.mjs \
//     --data scripts/pack-display.json [--market https://facet.finddatatech.cloud] \
//     [--only id1,id2] [--limit 5] [--apply]
//
// 认证：市场用 Logto 会话 cookie；脚本不管理登录，cookie 由操作者提供
// （浏览器登录后从 DevTools 复制），只用于本次进程，不落盘。
//
// 安全：unlisted 包默认跳过——publishVersion 会顺手把它重新挂牌，回填不该改可见性。

import { readFile } from "node:fs/promises";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { createRequire } from "node:module";
import { validatePackManifest, packLimits, missingDisplayFields } from "../lib/pack-manifest.js";

const require = createRequire(import.meta.url);

const MARKET_DEFAULT = "https://facet.finddatatech.cloud";

function arg(argv, name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const next = argv[i + 1];
  return next && !next.startsWith("--") ? next : true;
}

/** Merge only the reviewed display fields; runtime fields are never touched. */
export function mergeDisplay(manifest, entry) {
  const out = { ...manifest };
  for (const f of ["identity", "promise", "audience", "outcomes", "examples", "domain"]) {
    if (entry[f] !== undefined) out[f] = entry[f];
  }
  return out;
}

async function jsonFetch(url, opts, cookie) {
  const res = await fetch(url, {
    ...opts,
    headers: { "content-type": "application/json", cookie, ...(opts.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${body?.error ?? JSON.stringify(body)}`);
  return body;
}

async function main(argv) {
  const dataPath = arg(argv, "data", "scripts/pack-display.json");
  const market = String(arg(argv, "market", MARKET_DEFAULT)).replace(/\/$/, "");
  const cookie = process.env.FACET_COOKIE ?? "";
  const apply = argv.includes("--apply");
  const only = (arg(argv, "only", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const limit = Number(arg(argv, "limit", 0)) || 0;
  // `--db <packs.db>`：离线模式（作者身份无法登录时用）。直接给 pack_versions
  // 追加一行新版本，不改作者、不动 unlisted；须先停 facet pod（单副本、WAL）。
  const dbPath = arg(argv, "db", "");

  if (apply && !cookie && !dbPath) {
    console.error("--apply 需要 FACET_COOKIE 或 --db <packs.db>");
    process.exit(2);
  }

  const data = JSON.parse(await readFile(dataPath, "utf8"));
  const entries = Object.entries(data.packs ?? {});
  const limits = packLimits();

  const plan = [];
  for (const [id, entry] of entries) {
    if (only.length > 0 && !only.includes(id)) continue;
    if (!entry?.reviewed) {
      plan.push({ id, skip: "未审阅（reviewed=false）" });
      continue;
    }
    plan.push({ id, entry });
  }

  console.log(`数据文件：${dataPath}；包数 ${entries.length}；待处理 ${plan.filter((p) => p.entry).length}`);
  let applied = 0;
  for (const item of plan) {
    if (!item.entry) {
      console.log(`  · ${item.id} — 跳过：${item.skip}`);
      continue;
    }
    if (limit && applied >= limit) break;
    if (dbPath) {
      applied += applyDbOne(dbPath, item, limits, apply);
      continue;
    }
    // Detail read gives the current manifest AND the unlisted flag.
    const detail = await jsonFetch(`${market}/api/packs/${encodeURIComponent(item.id)}`, {}, cookie ?? "");
    if (detail.unlisted === true) {
      console.log(`  · ${item.id} — 跳过：unlisted`);
      continue;
    }
    const merged = mergeDisplay(detail.manifest ?? {}, item.entry);
    const errors = validatePackManifest(merged, limits);
    if (errors.length > 0) {
      console.log(`  ✗ ${item.id} — 校验失败：`);
      for (const e of errors) console.log(`      ${e.field ?? ""} ${e.error ?? e}`);
      continue;
    }
    const gaps = missingDisplayFields(merged);
    const line = `  ${apply ? "→" : "·"} ${item.id} v${detail.version}→v${detail.version + 1} 缺口=[${gaps.join(",") || "无"}]`;
    if (!apply) {
      console.log(line);
      applied += 1;
      continue;
    }
    try {
      const out = await jsonFetch(
        `${market}/api/packs`,
        { method: "POST", body: JSON.stringify({ packId: item.id, manifest: merged }) },
        cookie,
      );
      console.log(`${line} → 已发布 v${out.version ?? "?"}`);
      applied += 1;
    } catch (e) {
      console.log(`${line} → 失败：${e.message}`);
    }
  }
  console.log(apply ? `\n完成：${applied} 个包` : `\n[dry-run] 计划 ${applied} 个包；加 --apply 发布。`);
}

/** Offline apply for one pack. Returns 1 when applied (or planned). */
function applyDbOne(dbPath, item, limits, apply) {
  const Database = require("better-sqlite3");
  const db = new Database(dbPath);
  try {
    const pack = db.prepare(`SELECT id, author_email, unlisted FROM packs WHERE id = ?`).get(item.id);
    if (!pack) {
      console.log(`  · ${item.id} — 跳过：库中无此包`);
      return 0;
    }
    if (pack.unlisted) {
      console.log(`  · ${item.id} — 跳过：unlisted`);
      return 0;
    }
    const latest = db
      .prepare(`SELECT * FROM pack_versions WHERE pack_id = ? ORDER BY version DESC LIMIT 1`)
      .get(item.id);
    if (!latest) {
      console.log(`  · ${item.id} — 跳过：没有版本行`);
      return 0;
    }
    const manifest = mergeDisplay(JSON.parse(latest.manifest), item.entry);
    const errors = validatePackManifest(manifest, limits);
    if (errors.length > 0) {
      console.log(`  ✗ ${item.id} — 校验失败：`);
      for (const e of errors) console.log(`      ${e.field ?? ""} ${e.error ?? e}`);
      return 0;
    }
    const gaps = missingDisplayFields(manifest);
    const next = latest.version + 1;
    const line = `  ${apply ? "→" : "·"} ${item.id} v${latest.version}→v${next} 缺口=[${gaps.join(",") || "无"}]`;
    if (!apply) {
      console.log(line);
      return 1;
    }
    const now = Date.now();
    db.prepare(
      `INSERT INTO pack_versions (pack_id, version, name, description, tags, manifest, author_email, published_at, vendor, price_usd, price_kind, period_days)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      item.id,
      next,
      manifest.name,
      manifest.description || "",
      JSON.stringify(manifest.tags ?? []),
      JSON.stringify(manifest),
      pack.author_email,
      now,
      latest.vendor ?? null,
      latest.price_usd ?? null,
      latest.price_kind ?? null,
      latest.period_days ?? null,
    );
    const domains = Array.isArray(item.entry.domain) ? item.entry.domain : [];
    if (domains.length > 0) {
      db.prepare(`UPDATE packs SET domains = ? WHERE id = ?`).run(JSON.stringify(domains), item.id);
    }
    console.log(`${line} → 已写入 v${next}`);
    return 1;
  } finally {
    db.close();
  }
}

const isMain = isEntrypoint(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e?.message ?? e);
    process.exit(1);
  });
}
