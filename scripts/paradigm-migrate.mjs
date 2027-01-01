#!/usr/bin/env node
// 范式迁移机（paradigm migration）：把「一次范式调整要扫很多个地方」做成可执行的东西。
//
// 范式 = 一份声明式定义（config/paradigms/<id>.json）：目标形态 + 判定规则 + 配额 + 波次。
// 本脚本吃「范式定义 + 一个 pack 仓库检出的路径」，产出：
//   scan  每个 pack 的现状与判定（entry / folded / needs-ability / keep-asset / platform）
//   apply 把可确定的部分写回 manifest（折叠标记），默认 dry-run，--write 才落盘
//   lint  闸：P1–P5，支持棘轮基线（历史欠账放行、新增即拦），可跑 CI
//   plan  把待迁移的域切成并行波次，每域一路（给 Tide 多会话派活用）
//
// 设计约束：
// - 判定必须是纯函数（judge），一个 pack 的结论不依赖处理顺序，便于多路并行与复核。
// - apply 只做「可机械判定」的改动；需要人来定调（能力怎么上收）的，判定成 needs-ability，
//   脚本不动它，避免 24 小时迭代里被脚本悄悄改坏。
// - 未知即 unknown，不把「没报错」当通过。
//
// 用法：
//   node scripts/paradigm-migrate.mjs scan  --packs <dir> --definition config/paradigms/solution-pack-consolidation.json --out /tmp/scan.json --md /tmp/scan.md
//   node scripts/paradigm-migrate.mjs apply --packs <dir> --definition <...> [--write] [--validator lib/pack-manifest.js]
//   node scripts/paradigm-migrate.mjs lint  --packs <dir> --definition <...> [--baseline <json>] [--write-baseline <json>]
//   node scripts/paradigm-migrate.mjs plan  --packs <dir> --definition <...> --wave wave1 --capacity 4
//   node scripts/paradigm-migrate.mjs self-test

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function walkManifests(root) {
  const out = [];
  const entries = fs.readdirSync(root, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (ent.name.startsWith(".") || ent.name === "node_modules" || ent.name === "docs" || ent.name === "scripts") continue;
    const dir = path.join(root, ent.name);
    const manifestDirect = path.join(dir, "manifest.json");
    if (fs.existsSync(manifestDirect)) {
      out.push({ dir, domain: "", id: ent.name, manifestPath: manifestDirect });
      continue;
    }
    for (const sub of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      const manifestPath = path.join(dir, sub.name, "manifest.json");
      if (fs.existsSync(manifestPath)) {
        out.push({ dir: path.join(dir, sub.name), domain: ent.name, id: sub.name, manifestPath });
      }
    }
  }
  return out;
}

function skillNames(manifest) {
  return (manifest.skills || [])
    .map((s) => (typeof s === "string" ? s : s?.name || s?.id || ""))
    .filter(Boolean);
}

function abilityRefs(manifest) {
  const raw = manifest.abilityRefs ?? (manifest.uses && manifest.uses.abilities) ?? manifest.abilities;
  const list = typeof raw === "string" ? [raw] : raw || [];
  return list
    .map((r) => (typeof r === "string" ? r : r && r.id ? `${r.id}${r.range && r.range !== "*" ? "@" + r.range : ""}` : ""))
    .filter(Boolean);
}

function mcpServers(manifest) {
  const set = new Set(Object.keys(manifest.mcpServers || {}));
  for (const agent of manifest.agents || []) {
    for (const name of Object.keys((agent.resources && agent.resources.mcpTools) || {})) set.add(name);
  }
  return [...set].sort();
}

// 一个 pack 的现状（纯数据，不含判定）
export function classifyPack(entry, definition) {
  const manifest = readJson(entry.manifestPath);
  const domain = entry.domain || manifest.domain || "";
  const agents = manifest.agents || [];
  const isBusiness = definition.scope.businessDomains.includes(domain);
  const isPlatform = definition.scope.platformDomains.includes(domain) && !isBusiness;
  const category = String(manifest.category || "");
  return {
    id: entry.id,
    dir: entry.dir,
    manifestPath: entry.manifestPath,
    domain,
    manifestDomain: manifest.domain || null,
    category,
    agents: agents.length,
    agentIds: agents.map((a) => a.id).filter(Boolean),
    skills: skillNames(manifest).length,
    abilityRefs: abilityRefs(manifest),
    servers: mcpServers(manifest),
    hasBoard: Boolean(manifest.board),
    hasConsole: Boolean(manifest.console),
    hasMonitoring: Boolean(manifest.monitoring),
    hasDashboards: Array.isArray(manifest.dashboards) && manifest.dashboards.length > 0,
    scopeKind: isPlatform ? "platform" : isBusiness ? "business" : "unregistered",
    supersededBy: manifest.supersededBy || null,
    paradigmMarker: manifest.paradigm || null,
  };
}

function entryScore(row) {
  return [
    row.abilityRefs.length > 0 ? 1 : 0,
    row.hasBoard && row.hasConsole ? 1 : 0,
    row.hasMonitoring ? 1 : 0,
    row.hasDashboards ? 1 : 0,
    row.agents,
  ];
}

function compareEntry(a, b) {
  const sa = entryScore(a);
  const sb = entryScore(b);
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return sb[i] - sa[i];
  }
  // 同分时取字典序小的作为 entry，保证多路并行下判定稳定可复现
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// —— 域目录（判定权的落点）：每域一个文件，一路会话认领一个，互不改写 ——
export function loadDirectories(dirRoot) {
  const out = new Map();
  if (!dirRoot || !fs.existsSync(dirRoot)) return out;
  // 文件名默认即域名；分期车道写出的 `erp-uplift.json` / `invest-forging.json`
  // 这类带车道后缀的文件，以文档内的 `domain` 字段为权威归到同一域。
  for (const ent of fs.readdirSync(dirRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isFile() || !ent.name.endsWith(".json")) continue;
    const fallbackDomain = ent.name.slice(0, -".json".length);
    try {
      const doc = readJson(path.join(dirRoot, ent.name));
      const domain = (typeof doc.domain === "string" && doc.domain.trim()) || fallbackDomain;
      out.set(domain, { ...doc, _file: path.join(dirRoot, ent.name) });
    } catch (err) {
      out.set(fallbackDomain, { _invalid: String(err && err.message || err), _file: path.join(dirRoot, ent.name) });
    }
  }
  return out;
}

// 判定（纯函数）：一个 pack 的结论不依赖处理顺序；目录文件存在时以目录为权威，否则按范式的评分规则给临时结论
export function judge(rows, definition, directories = new Map()) {
  const byDomain = new Map();
  for (const row of rows) {
    if (!byDomain.has(row.domain)) byDomain.set(row.domain, []);
    byDomain.get(row.domain).push(row);
  }

  const verdicts = new Map();
  const violations = [];

  for (const [domain, domainRows] of byDomain) {
    const scopeKind = domainRows[0].scopeKind;
    if (scopeKind === "platform") {
      for (const row of domainRows) verdicts.set(row.id, { verdict: "platform", reason: "平台域，不受域收敛约束" });
      continue;
    }
    if (scopeKind === "unregistered") {
      for (const row of domainRows) {
        verdicts.set(row.id, { verdict: "unregistered", reason: "域不在范式声明的 business/platform 清单里" });
        violations.push({ rule: "P0", pack: row.id, severity: "warn", detail: `域 '${domain}' 未在范式定义中登记` });
      }
      continue;
    }

    const assets = domainRows.filter((r) => r.agents === 0 || !["fleet", "facet"].includes(r.category));
    const candidates = domainRows.filter((r) => r.agents > 0 && ["fleet", "facet"].includes(r.category));
    const dirDoc = directories.get(domain) || null;

    // 双胞胎：X 与 X-roles 同时存在
    const pairs = [];
    for (const cand of candidates) {
      if (!cand.id.endsWith("-roles")) continue;
      const base = cand.id.slice(0, -"-roles".length);
      const partner = candidates.find((c) => c.id === base);
      if (partner) pairs.push({ base: partner, roles: cand });
    }

    let entry = null;
    let entrySource = "none";
    if (dirDoc && dirDoc.entry) {
      entry = candidates.find((c) => c.id === dirDoc.entry) || null;
      entrySource = "directory";
      if (!entry) {
        violations.push({ rule: "P1", pack: domain, severity: "fail", detail: `目录声明的 entry '${dirDoc.entry}' 在该域不存在` });
      }
    } else if (candidates.length) {
      entry = [...candidates].sort(compareEntry)[0];
      entrySource = "provisional";
      violations.push({
        rule: "P0",
        pack: domain,
        severity: "warn",
        detail: `域 '${domain}' 还没有目录决策（config/paradigm-directories/${definition.id}/${domain}.json），当前按评分临时取 ${entry.id}`,
      });
    }
    if (!entry && candidates.length === 0) entrySource = "protocol-domain";

    const foldedIds = new Map(); // id -> supersededBy
    if (dirDoc && Array.isArray(dirDoc.folded)) {
      for (const item of dirDoc.folded) {
        const id = typeof item === "string" ? item : item && item.id;
        const to = (typeof item === "object" && item && item.supersededBy) || (entry ? entry.id : null);
        if (id) foldedIds.set(id, to);
      }
    } else if (entry) {
      for (const pair of pairs) {
        if (pair.base.id === entry.id) foldedIds.set(pair.roles.id, entry.id);
        else if (pair.roles.id === entry.id) foldedIds.set(pair.base.id, entry.id);
        else foldedIds.set(pair.roles.id, pair.base.id);
      }
    }

    let activeCount = 0;
    let activeAssets = 0;
    for (const row of domainRows) {
      // 目录是权威：即使 0 岗位壳包通常算 keep-asset，目录显式列进 folded 时也按折叠处理。
      if (foldedIds.has(row.id)) {
        const to = foldedIds.get(row.id);
        verdicts.set(row.id, { verdict: "folded", supersededBy: to, reason: `目录决策折叠到 ${to}，保留 ${to}` });
        if (row.supersededBy !== to) {
          violations.push({ rule: "P2", pack: row.id, severity: "fail", detail: `双胞胎未折叠：supersededBy=${row.supersededBy || "(缺)"}，应为 ${to}` });
        } else if (!row.paradigmMarker) {
          violations.push({ rule: "P3", pack: row.id, severity: "fail", detail: "折叠包缺 paradigm 标记" });
        }
        continue;
      }
      if (assets.includes(row)) {
        verdicts.set(row.id, { verdict: "keep-asset", reason: "资产包（0 岗位或非方案类别），保留" });
        activeCount += 1;
        activeAssets += 1;
        continue;
      }
      if (entry && row.id === entry.id) {
        verdicts.set(row.id, { verdict: "entry", reason: `域内唯一方案（来源：${entrySource}）` });
        activeCount += 1;
        if (row.abilityRefs.length === 0) {
          violations.push({ rule: "P4", pack: row.id, severity: "fail", detail: "entry 未声明 abilityRefs（能力仍内嵌在包里）" });
        }
        continue;
      }
      verdicts.set(row.id, {
        verdict: "needs-ability",
        candidateEntry: entry ? entry.id : null,
        reason: entry ? `域内第二个方案：先把能力上收为 ability，再并入 ${entry.id}` : "域内没有 entry 可并入",
      });
      activeCount += 1;
    }

    const quota = definition.quota.maxActivePacksPerDomain;
    if (candidates.length && !entry) {
      violations.push({ rule: "P1", pack: domain, severity: "fail", detail: `域 '${domain}' 没有 entry` });
    }
    if (candidates.length && activeCount > quota) {
      violations.push({
        rule: "P5",
        pack: domain,
        severity: "fail",
        detail: `域 active ${activeCount} 包（entry ${entry ? entry.id : "无"} + 资产 ${activeAssets} + 待上收 ${activeCount - activeAssets - (entry ? 1 : 0)}）超出配额 ${quota}`,
      });
    }
  }

  return { verdicts, violations };
}

function summarize(rows, verdicts, violations) {
  const countBy = (key) => {
    const acc = {};
    for (const row of rows) {
      const v = verdicts.get(row.id)?.verdict || "unknown";
      if (key === "verdict") acc[v] = (acc[v] || 0) + 1;
    }
    return acc;
  };
  const ruleCounts = {};
  for (const v of violations) ruleCounts[v.rule] = (ruleCounts[v.rule] || 0) + 1;
  return {
    packs: rows.length,
    byVerdict: countBy("verdict"),
    byRule: ruleCounts,
    fail: violations.filter((v) => v.severity === "fail").length,
    warn: violations.filter((v) => v.severity === "warn").length,
  };
}

// —— 可机械执行的改动：折叠标记 ——
// 幂等：字段已存在时改值，不存在时才插；插入只在 `{` 之后加行，保持原缩进与其余行不动
// （整文件重排过一次 docs 目录的 851 行 diff，教训见 docs/contributing.md）。
function setFields(manifestText, fields) {
  let text = manifestText;
  const pending = [];
  for (const [key, value] of Object.entries(fields)) {
    const re = new RegExp(`("${key}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`);
    if (re.test(text)) {
      text = text.replace(re, (_m, head) => `${head}${JSON.stringify(value)}`);
    } else {
      pending.push([key, value]);
    }
  }
  if (!pending.length) return text;
  const open = text.indexOf("{");
  if (open < 0) throw new Error("manifest 不是 JSON 对象");
  const rest = text.slice(open + 1);
  const m = rest.match(/\r?\n([ \t]+)"/);
  const pad = m ? m[1] : "  ";
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = pending.map(([k, v]) => `${pad}${JSON.stringify(k)}: ${JSON.stringify(v)},`).join(nl);
  const head = text.slice(0, open + 1);
  return `${head}${nl}${lines}${rest.startsWith(nl) ? "" : nl}${rest}`;
}

async function validateManifests(files, validatorPath) {
  if (!validatorPath) return { ok: null, note: "未提供 --validator，跳过字段级校验" };
  const mod = await import(path.resolve(validatorPath));
  const errors = [];
  for (const file of files) {
    const manifest = readJson(file);
    const errs = mod.validatePackManifest(manifest) || [];
    if (errs.length) errors.push({ file, errors: errs.map((e) => e.error || String(e)) });
  }
  return { ok: errors.length === 0, checked: files.length, errors };
}


function defaultDirectoryRoot(definition) {
  return path.join("config/paradigm-directories", definition.id);
}

function cmdScan(args) {
  const definition = readJson(args.definition);
  const directories = loadDirectories(args.directory || defaultDirectoryRoot(definition));
  const rows = walkManifests(args.packs).map((e) => classifyPack(e, definition));
  const { verdicts, violations } = judge(rows, definition, directories);
  const summary = summarize(rows, verdicts, violations);
  const decidedDomains = [...directories.keys()].filter((d) => !directories.get(d)._invalid);
  const businessDomains = [...new Set(rows.filter((r) => r.scopeKind === "business").map((r) => r.domain))];
  const doc = {
    paradigm: definition.id,
    version: definition.version,
    generatedAt: new Date().toISOString(),
    packsRoot: args.packs,
    directoryCoverage: {
      decided: decidedDomains.sort(),
      missing: businessDomains.filter((d) => !decidedDomains.includes(d)).sort(),
    },
    summary,
    violations,
    rows: rows.map((r) => ({ ...r, verdict: verdicts.get(r.id) || null })),
  };
  if (args.out) fs.writeFileSync(args.out, JSON.stringify(doc, null, 1));
  if (args.md) {
    const lines = [
      `# 范式扫描：${definition.title}（v${definition.version}）`,
      "",
      `- 仓库：\`${args.packs}\`　pack 数：${summary.packs}`,
      `- 判定分布：${Object.entries(summary.byVerdict).map(([k, v]) => `${k} ${v}`).join("｜")}`,
      `- 违规：fail ${summary.fail}｜warn ${summary.warn}（${Object.entries(summary.byRule).map(([k, v]) => `${k} ${v}`).join("，") || "无"}）`,
      "",
      "| 域 | pack | 类别 | 岗位 | 能力引用 | 判定 |",
      "|---|---|---|---|---|---|",
    ];
    for (const r of doc.rows) {
      lines.push(`| ${r.domain} | ${r.id} | ${r.category} | ${r.agents} | ${r.abilityRefs.join(", ") || "—"} | ${r.verdict?.verdict || "—"} |`);
    }
    lines.push("", "## 违规明细", "");
    for (const v of violations) lines.push(`- **${v.rule}** ${v.pack}：${v.detail}`);
    fs.writeFileSync(args.md, lines.join("\n") + "\n");
  }
  console.log(JSON.stringify({ ok: true, summary, violations: violations.length }, null, 1));
  return 0;
}

async function cmdApply(args) {
  const definition = readJson(args.definition);
  const directories = loadDirectories(args.directory || defaultDirectoryRoot(definition));
  const rows = walkManifests(args.packs).map((e) => classifyPack(e, definition));
  const { verdicts } = judge(rows, definition, directories);
  const marker = `${definition.id}@${definition.version}`;
  const planned = [];
  for (const row of rows) {
    const v = verdicts.get(row.id);
    if (!v || v.verdict !== "folded") continue;
    if (row.supersededBy === v.supersededBy && row.paradigmMarker === marker) continue;
    // supersededBy 指向域 entry 为准（目录决策可能把折叠目标改到域级 entry）
    planned.push({ row, fields: { supersededBy: v.supersededBy, paradigm: marker } });
  }
  if (!args.write) {
    console.log(JSON.stringify({ ok: true, dryRun: true, wouldWrite: planned.map((p) => p.row.manifestPath) }, null, 1));
    return 0;
  }
  for (const item of planned) {
    const text = fs.readFileSync(item.row.manifestPath, "utf8");
    fs.writeFileSync(item.row.manifestPath, setFields(text, item.fields));
  }
  const check = await validateManifests(planned.map((p) => p.row.manifestPath), args.validator);
  console.log(JSON.stringify({ ok: check.ok !== false, wrote: planned.length, files: planned.map((p) => p.row.manifestPath), validation: check }, null, 1));
  return check.ok === false ? 1 : 0;
}

// —— 可机械执行的改动之二：abilityRefs 形状归一 ——
// 内核校验器只接受 `{ id, range? }` 或裸 id 字符串；`"id@^1"` 这种拼接串会被判
// ABILITY_REF_INVALID。仓库里早期迁移留下的就是拼接串，必须在写回时归一，否则
// 「声明了引用」在安装面根本过不去。
export function fixAbilityRefsText(text) {
  const key = '"abilityRefs"';
  const at = text.indexOf(key);
  if (at < 0) return { text, changed: 0 };
  const open = text.indexOf("[", at);
  if (open < 0) return { text, changed: 0 };
  let depth = 0;
  let end = -1;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return { text, changed: 0 };
  const body = text.slice(open + 1, end);
  let changed = 0;
  const fixed = body.replace(/"([A-Za-z0-9][A-Za-z0-9._-]*)@([~^*]?[0-9]+(?:\.[0-9x*]+)*)"/g, (_m, id, range) => {
    changed += 1;
    return `{"id":"${id}","range":"${range}"}`;
  });
  if (!changed) return { text, changed: 0 };
  return { text: text.slice(0, open + 1) + fixed + text.slice(end), changed };
}

async function cmdFix(args) {
  const definition = readJson(args.definition);
  const walks = walkManifests(args.packs);
  const targets = [];
  for (const entry of walks) {
    const before = fs.readFileSync(entry.manifestPath, "utf8");
    const { text, changed } = fixAbilityRefsText(before);
    if (changed) targets.push({ entry, before, after: text, changed });
  }
  const pre = await validateManifests(targets.map((t) => t.entry.manifestPath), args.validator);
  if (!args.write) {
    console.log(JSON.stringify({ ok: true, dryRun: true, files: targets.map((t) => t.entry.manifestPath), preErrors: pre }, null, 1));
    return 0;
  }
  for (const t of targets) fs.writeFileSync(t.entry.manifestPath, t.after);
  const post = await validateManifests(targets.map((t) => t.entry.manifestPath), args.validator);
  const postErrors = (post.errors || []).length;
  const preErrors = (pre.errors || []).length;
  const introduced = [];
  for (const item of post.errors || []) {
    const previous = (pre.errors || []).find((p) => p.file === item.file);
    if (!previous) introduced.push(item);
  }
  console.log(JSON.stringify({
    ok: introduced.length === 0,
    wrote: targets.length,
    files: targets.map((t) => t.entry.manifestPath),
    preErrors,
    postErrors,
    introduced,
    paradigm: definition.id,
  }, null, 1));
  return introduced.length === 0 ? 0 : 1;
}

// 全仓校验（不写任何东西）：把「字段在不在」换成「内核校验器过不过」
async function cmdVerify(args) {
  const validatorPath = args.validator || "lib/pack-manifest.js";
  const files = walkManifests(args.packs).map((e) => e.manifestPath);
  const res = await validateManifests(files, validatorPath);
  const bad = (res.errors || []).map((e) => ({ file: e.file.replace(args.packs, "").replace(/^\//, ""), errors: e.errors }));
  console.log(JSON.stringify({ ok: bad.length === 0, checked: files.length, bad: bad.length, details: bad.slice(0, 40) }, null, 1));
  return bad.length === 0 ? 0 : 1;
}

function cmdLint(args) {
  const definition = readJson(args.definition);
  const directories = loadDirectories(args.directory || defaultDirectoryRoot(definition));
  const rows = walkManifests(args.packs).map((e) => classifyPack(e, definition));
  const { verdicts, violations } = judge(rows, definition, directories);
  const summary = summarize(rows, verdicts, violations);

  let exiting = violations.filter((v) => v.severity === "fail");
  if (args.baseline) {
    const base = readJson(args.baseline);
    const growth = {};
    for (const rule of new Set([...Object.keys(base.byRule || {}), ...Object.keys(summary.byRule)])) {
      const delta = (summary.byRule[rule] || 0) - (base.byRule?.[rule] || 0);
      if (delta > 0) growth[rule] = delta;
    }
    const ratchetFail = Object.keys(growth).length > 0;
    console.log(JSON.stringify({ ok: !ratchetFail, mode: "ratchet", summary, growth, violations }, null, 1));
    return ratchetFail ? 1 : 0;
  }
  if (args.writeBaseline) {
    fs.writeFileSync(args.writeBaseline, JSON.stringify({ byRule: summary.byRule, packs: summary.packs, byVerdict: summary.byVerdict, at: new Date().toISOString() }, null, 1));
  }
  console.log(JSON.stringify({ ok: exiting.length === 0, mode: "strict", summary, violations: exiting }, null, 1));
  return exiting.length === 0 ? 0 : 1;
}

function cmdPlan(args) {
  const definition = readJson(args.definition);
  const directories = loadDirectories(args.directory || defaultDirectoryRoot(definition));
  const rows = walkManifests(args.packs).map((e) => classifyPack(e, definition));
  const { verdicts } = judge(rows, definition, directories);
  const wave = definition.waves[args.wave];
  if (!wave) throw new Error(`范式定义里没有波次 ${args.wave}`);
  const lanes = wave.map((domain) => {
    const domainRows = rows.filter((r) => r.domain === domain);
    const entry = domainRows.find((r) => verdicts.get(r.id)?.verdict === "entry");
    const folded = domainRows.filter((r) => verdicts.get(r.id)?.verdict === "folded").map((r) => r.id);
    const pending = domainRows.filter((r) => verdicts.get(r.id)?.verdict === "needs-ability").map((r) => r.id);
    return {
      lane: domain,
      entry: entry ? entry.id : null,
      packs: domainRows.map((r) => r.id),
      folded,
      pendingAbilityUplift: pending,
      directoryFile: path.join(defaultDirectoryRoot(definition), `${domain}.json`),
      directoryDecided: directories.has(domain),
      isolation: `只改 ${domain}/ 目录下的 manifest 与本域目录文件，禁改其他域`,
      acceptance: [
        `node scripts/paradigm-migrate.mjs lint --packs <fleet-packs> --definition config/paradigms/${definition.id}.json --baseline <baseline>`,
        "fleet-packs 内该域 manifest 全部通过 validatePackManifest（errors=0）",
      ],
      evidence: `docs/ability-portfolio/paradigm-${definition.id}-${domain}.md`,
    };
  });
  const capacity = args.capacity ? Number(args.capacity) : lanes.length;
  console.log(JSON.stringify({
    ok: true,
    paradigm: definition.id,
    version: definition.version,
    wave: args.wave,
    capacity,
    lanes,
    dispatchHint: `facet sprint plan --repo <repo> --capacity ${capacity} 后 facet sprint run --id <sprintId> --capacity ${capacity} --harness doubao-acp`,
  }, null, 1));
  return 0;
}

function selfTest() {
  const definition = readJson(path.resolve("config/paradigms/solution-pack-consolidation.json"));
  const mk = (id, domain, extra = {}) => ({
    id,
    dir: `${domain}/${id}`,
    manifestPath: "",
    domain,
    manifestDomain: extra.manifestDomain || null,
    category: extra.category || "fleet",
    agents: extra.agents ?? 3,
    agentIds: [],
    skills: 0,
    abilityRefs: extra.abilityRefs || ["core@^1"],
    servers: [],
    hasBoard: extra.hasBoard ?? true,
    hasConsole: extra.hasConsole ?? true,
    hasMonitoring: extra.hasMonitoring ?? true,
    hasDashboards: extra.hasDashboards ?? true,
    scopeKind: extra.scopeKind
      || (definition.scope.platformDomains.includes(domain) ? "platform"
        : definition.scope.businessDomains.includes(domain) ? "business" : "unregistered"),
    supersededBy: extra.supersededBy ?? null,
    paradigmMarker: extra.paradigmMarker ?? null,
  });
  const cases = [];
  const expect = (name, rows, want, wantRules = []) => cases.push({ name, rows, want, wantRules });

  expect("单方案干净", [mk("a-fleet", "erp")], { "a-fleet": "entry" }, []);
  expect("双胞胎折叠干净", [
    mk("a-fleet", "erp"),
    mk("a-fleet-roles", "erp", { supersededBy: "a-fleet", paradigmMarker: "solution-pack-consolidation@1" }),
  ], { "a-fleet": "entry", "a-fleet-roles": "folded" }, []);
  expect("双胞胎未折叠报 P2", [mk("a-fleet", "erp"), mk("a-fleet-roles", "erp")], { "a-fleet-roles": "folded" }, ["P2"]);
  expect("折叠缺标记报 P3", [mk("a-fleet", "erp"), mk("a-fleet-roles", "erp", { supersededBy: "a-fleet" })], { "a-fleet-roles": "folded" }, ["P3"]);
  expect("域内第二个方案判 needs-ability（两方案未超配额不报 P5）", [mk("a-fleet", "erp"), mk("b-fleet", "erp")], { "b-fleet": "needs-ability" }, []);
  expect("域内三方案超配额报 P5", [mk("a-fleet", "erp"), mk("b-fleet", "erp"), mk("c-fleet", "erp")], { "c-fleet": "needs-ability" }, ["P5"]);
  expect("entry 无能力引用报 P4", [mk("a-fleet", "erp", { abilityRefs: [] })], { "a-fleet": "entry" }, ["P4"]);
  expect("资产包保留且计入配额", [
    mk("a-fleet", "erp"),
    mk("kernel", "erp", { agents: 0, category: "facet" }),
    mk("b-fleet", "erp", { agents: 3 }),
  ], { kernel: "keep-asset", "a-fleet": "entry" }, ["P5"]);
  expect("平台域不判收敛", [mk("s1", "shared", { category: "fleet-shared" }), mk("s2", "shared", { category: "fleet-shared" })], { s1: "platform", s2: "platform" }, []);
  expect("未登记域报 P0", [mk("x", "nowhere")], { x: "unregistered" }, ["P0"]);

  const failures = [];
  for (const c of cases) {
    const { verdicts, violations } = judge(c.rows, definition);
    for (const [id, want] of Object.entries(c.want)) {
      const got = verdicts.get(id)?.verdict;
      if (got !== want) failures.push(`${c.name}：${id} 期望 ${want}，实际 ${got}`);
    }
    const rules = new Set(violations.map((v) => v.rule));
    for (const rule of c.wantRules) if (!rules.has(rule)) failures.push(`${c.name}：期望命中 ${rule}，实际 ${[...rules].join(",") || "无"}`);
    if (c.wantRules.length === 0) {
      const fail = violations.filter((v) => v.severity === "fail");
      if (fail.length) failures.push(`${c.name}：期望零 fail，实际 ${fail.map((v) => v.rule).join(",")}`);
    }
  }

  // 目录是权威：显式折叠的 0 岗位壳包按 folded 处理，不再计入 keep-asset / quota
  {
    const shell = mk("a-shell", "erp", { agents: 0, category: "fleet", supersededBy: "a-fleet", paradigmMarker: "solution-pack-consolidation@1" });
    const dirs = new Map([["erp", { entry: "a-fleet", folded: [{ id: "a-shell", supersededBy: "a-fleet" }] }]]);
    const { verdicts, violations } = judge([mk("a-fleet", "erp"), shell], definition, dirs);
    if (verdicts.get("a-shell")?.verdict !== "folded") failures.push("目录折叠壳包：期望 folded，实际 " + verdicts.get("a-shell")?.verdict);
    if (violations.some((v) => v.severity === "fail")) failures.push("目录折叠壳包：期望零 fail，实际 " + violations.map((v) => v.rule).join(","));
  }

  // 文本插入必须保持原格式：1 空格缩进的 manifest 不许被整体重排
  const sample = '{\n "name": "x",\n "agents": []\n}\n';
  const marked = setFields(sample, { supersededBy: "y", paradigm: "p@1" });
  if (!marked.includes('\n "supersededBy": "y",') || marked.split("\n").length !== sample.split("\n").length + 2) {
    failures.push("setFields：应保持 1 空格缩进并只加两行");
  }
  try {
    JSON.parse(marked);
  } catch {
    failures.push("setFields：插入后不是合法 JSON");
  }

  if (failures.length) {
    console.log(JSON.stringify({ self_test: "fail", cases: cases.length, failures }, null, 1));
    return 1;
  }
  console.log(JSON.stringify({ self_test: "pass", cases: cases.length, format_cases: 1 }, null, 1));
  return 0;
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const args = { _: [] };
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) {
      args._.push(token);
      continue;
    }
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith("--")) {
      args[key] = true;
      args[key.replace(/-([a-z])/g, (_m2, c) => c.toUpperCase())] = true;
    } else {
      args[key] = next;
      args[key.replace(/-([a-z])/g, (_m2, c) => c.toUpperCase())] = next;
      i += 1;
    }
  }
  return { cmd, args };
}

async function main() {
  const { cmd, args } = parseArgs(process.argv.slice(2));
  if (cmd === "self-test") return selfTest();
  const required = cmd === "verify" ? ["packs"] : ["packs", "definition"];
  for (const key of required) {
    if (!args[key]) {
      console.error(`缺少 --${required}；可用子命令：scan / apply / lint / plan / self-test`);
      return 2;
    }
  }
  if (cmd === "scan") return cmdScan(args);
  if (cmd === "apply") return cmdApply(args);
  if (cmd === "lint") return cmdLint(args);
  if (cmd === "fix") return cmdFix(args);
  if (cmd === "verify") return cmdVerify(args);
  if (cmd === "plan") return cmdPlan(args);
  console.error(`未知子命令 ${cmd}`);
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error(JSON.stringify({ ok: false, error: String(err && err.message || err) }, null, 1));
    process.exit(1);
  });
}
