#!/usr/bin/env node
// ── continuous-work-catalog: 跨领域持续工作舰队九域覆盖矩阵 ──────────────────
//
// WHY (promise-continuous-work-fleets 1.1):
// 宣传口径承诺「多支 AI 团队同时替你工作」，但模板存在 ≠ 持续工作。本脚本把九大领域
// （软件研发 / ERP / 电商 / 投研 / 视频 / 法律 / 行业监测 / 教育 / 承诺市场）的候选舰队
// 从 fleet-packs 真源盘点成可机检矩阵：
//   domain / packId / fleetId / roles / cron / KPI / probe / verdict
// 缺域或候选无 packId 直接点名判红；缺模板 / 未实例化 / 探针未就绪只如实列出缺口，
// 不把模板或能力包冒充成持续工作。
//
// 数据源（只读、不联网）：
//   - fleet-packs 检出（--fleet-root / FLEET_PACKS_ROOT / FP_PACKS_ROOT /
//     ../fleet-packs / ~/finddata/fleet-packs）：各包 manifest.json + template.json
//     + README.md 的 packId 台账（市场登记 id 的仓内真源）。
//   - 可选链探针登记 chain-probes.json（--chain-probes / CHAIN_PROBES_FILE /
//     ../fd-infra-deploy/tools/chain-probes.json）：按 packId 命中条目取 probe/state。
//   - 可选实例记录（--instances / CONTINUOUS_WORK_INSTANCES /
//     scripts/continuous-work-instances.json）：
//       { instances: [{ domain, packId, fleetId, verdict, lastRunAt }] }
//     或 { "<domain>": { fleetId, verdict } }。无记录 = 未实例化（不猜）。
//
// 模式：
//   node scripts/continuous-work-catalog.mjs
//       打印九域矩阵与缺口。
//   node scripts/continuous-work-catalog.mjs --check
//       九域候选齐全且每域 packId 可解析 → exit 0；缺域/缺 packId → exit 1 点名；
//       fleet-packs 真源不可读 → exit 2（判不出，不假装通过）。
//   node scripts/continuous-work-catalog.mjs --check --require-instantiated
//       追加「模板未点火不算持续工作」判据：任一域无 fleetId → exit 1 并点名
//       「未实例化 / 未点火」。
//   node scripts/continuous-work-catalog.mjs --json
//       机器可读输出。
//   node scripts/continuous-work-catalog.mjs --selftest
//       纯判据层红/绿自证（不触盘）。
//
// 退出码：0 = pass；1 = fail（点名缺域/缺项）；2 = undetermined（源不可读，判不出）。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const PROBE_REL = "scripts/probe-continuous-work.mjs";
const PLACEHOLDER_CRON = "0 0 1 1 *";

// 九域为 spec（continuous-work-fleet「九大领域持续工作覆盖」）钉死的清单。
// candidates 第一项是该域的代表候选，其余为同域备选；候选全部来自 fleet-packs 真源目录。
export const REQUIRED_DOMAINS = Object.freeze([
  Object.freeze({ id: "software-dev", label: "软件研发", candidates: Object.freeze(["tide/tide-coding-fleet"]) }),
  Object.freeze({ id: "erp", label: "ERP", candidates: Object.freeze(["erp/erp-billing-fleet"]) }),
  Object.freeze({
    id: "ecommerce",
    label: "电商",
    candidates: Object.freeze(["crossborder/compliance-triage-fleet", "crossborder/logistics-watch-fleet"]),
  }),
  Object.freeze({
    id: "investment-research",
    label: "投研",
    candidates: Object.freeze(["invest/invest-team-forge", "invest/invest-team-grader"]),
  }),
  Object.freeze({ id: "video-creation", label: "视频", candidates: Object.freeze(["marketing/content-studio"]) }),
  Object.freeze({
    id: "legal",
    label: "法律",
    candidates: Object.freeze([
      "lex/statute-update-fleet",
      "lex/esign-contract-fleet",
      "lex/zhengxin-watch-fleet",
    ]),
  }),
  Object.freeze({
    id: "industry-monitoring",
    label: "行业监测",
    candidates: Object.freeze([
      "crossborder/industry-monitor-fleet",
      "hotel/industry-watch-fleet",
      "flower/industry-watch-fleet",
      "restaurant/industry-watch-fleet",
      "wire/intel-sentinel-fleet",
    ]),
  }),
  Object.freeze({ id: "education", label: "教育", candidates: Object.freeze(["qicai/edu-watch-fleet"]) }),
  Object.freeze({
    id: "commitment-market",
    label: "承诺市场",
    candidates: Object.freeze(["commitment/commitment-market-owner", "commitment/commitment-market-seeker"]),
  }),
]);

/** 解析 README.md 的 packId 台账（机器台账行 + 人类可读行里带 `（slug）` 的行）。 */
export function parsePackIdLedger(readmeText) {
  const map = new Map();
  if (typeof readmeText !== "string") return map;
  for (const line of readmeText.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((s) => s.trim());
    if (cells.length < 5) continue;
    const nameCell = cells[1];
    const idCell = cells[2];
    const m = /`([A-Za-z0-9_-]{16,32})`/.exec(idCell);
    if (!m) continue;
    const packId = m[1];
    if (/^[A-Za-z0-9._-]+$/.test(nameCell)) map.set(nameCell, packId);
    for (const pm of nameCell.matchAll(/[（(]([a-z0-9][a-z0-9._-]+)[）)]/g)) map.set(pm[1], packId);
  }
  return map;
}

function uniqueStrings(values) {
  const out = [];
  const seen = new Set();
  for (const v of values) {
    if (typeof v !== "string") continue;
    const s = v.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** 从 fleet 段提取 cron 列表（成员 cadence + trigger 边的 cron(...)）。 */
export function extractCrons(fleet) {
  const out = [];
  for (const member of fleet?.members ?? []) {
    const cron = member?.cadence?.cron;
    if (typeof cron === "string" && cron.trim()) out.push(cron.trim());
  }
  for (const edge of fleet?.orchestration?.edges ?? []) {
    if (edge?.kind !== "trigger") continue;
    const m = /^cron\((.+)\)$/.exec(String(edge.from ?? "").trim());
    if (m) out.push(m[1].trim());
  }
  return uniqueStrings(out);
}

/** 从 fleet 段提取 KPI 槽位 key 列表。 */
export function extractKpis(fleet) {
  const out = [];
  for (const member of fleet?.members ?? []) {
    for (const slot of member?.kpiSlots ?? []) {
      if (typeof slot === "string") out.push(slot);
      else if (slot && typeof slot === "object" && typeof slot.key === "string") out.push(slot.key);
    }
  }
  return uniqueStrings(out);
}

/** 成员角色：优先 fleet.members 的 title/ref；仅包无 fleet 时退回 manifest.agents 名称。 */
export function extractRoles({ fleet, manifest }) {
  const out = [];
  for (const member of fleet?.members ?? []) {
    const role = member?.title || member?.ref;
    if (typeof role === "string" && role.trim()) out.push(role.trim());
  }
  if (out.length === 0) {
    for (const agent of manifest?.agents ?? []) {
      const role = agent?.name || agent?.id;
      if (typeof role === "string" && role.trim()) out.push(role.trim());
    }
  }
  return uniqueStrings(out);
}

/**
 * 纯判据核心：把一份真实包数据（manifest/template/packId）折成矩阵一行。
 * 不读盘；调用方负责把真实文件喂进来。
 */
export function rowFromPack({
  domain,
  slug,
  manifest = null,
  template = null,
  packId = null,
  probeExists = false,
  chainProbe = null,
  instance = null,
}) {
  const fleet = template?.fleet ?? manifest?.fleet ?? null;
  const roles = extractRoles({ fleet, manifest });
  const crons = extractCrons(fleet);
  const kpis = extractKpis(fleet);
  const fleetId = typeof instance?.fleetId === "string" && instance.fleetId.trim() ? instance.fleetId.trim() : null;
  const verdict = instance?.verdict ?? null;
  const chainProbePath = typeof chainProbe?.probe === "string" && chainProbe.probe ? chainProbe.probe : null;
  const probe = chainProbePath ?? PROBE_REL;
  const probeReady = Boolean(chainProbePath || probeExists);

  const gaps = [];
  if (!manifest) gaps.push("包清单缺失（manifest.json）");
  if (!fleet) gaps.push("无 fleet 模板（缺编队/节奏/KPI 契约）");
  if (fleet) {
    if (roles.length === 0) gaps.push("成员角色缺");
    if (crons.length === 0) gaps.push("cron 节奏缺");
    if (kpis.length === 0) gaps.push("KPI 槽位缺");
  }
  if (!packId) gaps.push("packId 未铸造（市场未登记）");
  if (!fleetId) gaps.push("未实例化 / 未点火（fleetId 缺）");
  if (!probeReady) gaps.push(`探针未就绪（${PROBE_REL}）`);
  if (!verdict) gaps.push("无最近一次真实判据结果");
  if (crons.includes(PLACEHOLDER_CRON)) gaps.push(`节奏为占位 cron（${PLACEHOLDER_CRON}）`);

  return {
    domain: domain.id,
    label: domain.label,
    resolved: true,
    slug,
    packId: packId || null,
    packName: manifest?.name ?? template?.name ?? null,
    fleetId,
    roles,
    cron: crons,
    kpi: kpis,
    probe,
    probeReady,
    probeRegistered: Boolean(chainProbe),
    chainProbeState: chainProbe?.state ?? null,
    verdict,
    lastRunAt: instance?.lastRunAt ?? null,
    templatePresent: Boolean(fleet),
    instantiated: Boolean(fleetId),
    gaps,
  };
}

function unresolvedRow(domain, tried) {
  return {
    domain: domain.id,
    label: domain.label,
    resolved: false,
    slug: null,
    packId: null,
    packName: null,
    fleetId: null,
    roles: [],
    cron: [],
    kpi: [],
    probe: PROBE_REL,
    probeReady: false,
    probeRegistered: false,
    chainProbeState: null,
    verdict: null,
    lastRunAt: null,
    templatePresent: false,
    instantiated: false,
    gaps: [`缺候选（fleet-packs 中找不到 ${tried.join(" / ")}）`],
  };
}

/** 链探针条目匹配：优先 packId（唯一），退化到显式 domain/slug 字段。 */
export function findChainProbe(probes, { domain, slug, packId }) {
  for (const probe of probes ?? []) {
    if (!probe || typeof probe !== "object") continue;
    if (packId && probe.packId === packId) return probe;
    if (probe.domain === domain || probe.slug === slug || probe.fleet === slug) return probe;
    if (packId && JSON.stringify(probe).includes(packId)) return probe;
  }
  return null;
}

/** 归一化实例记录，支持数组与对象映射两种形态。 */
export function normalizeInstances(raw) {
  const map = new Map();
  if (!raw || typeof raw !== "object") return map;
  const add = (key, value) => {
    if (typeof key !== "string" || !key || !value || typeof value !== "object") return;
    map.set(key, { ...(map.get(key) ?? {}), ...value });
  };
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.instances) ? raw.instances : null;
  if (list) {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      for (const key of [item.domain, item.packId, item.slug]) add(key, item);
    }
  } else {
    for (const [key, value] of Object.entries(raw)) add(key, value);
  }
  return map;
}

/**
 * 纯构建：按 REQUIRED_DOMAINS 顺序为每域选第一个真实存在的候选并折行。
 * readPack(slug) → { exists, manifest, template }；ledger 为 Map<slug, packId>。
 */
export function buildCatalog({
  domains = REQUIRED_DOMAINS,
  ledger = new Map(),
  readPack,
  probeExists = false,
  chainProbes = [],
  instances = new Map(),
}) {
  const rows = [];
  for (const domain of domains) {
    const tried = [];
    let chosen = null;
    let pack = null;
    for (const slug of domain.candidates) {
      tried.push(slug);
      const data = readPack(slug);
      if (data?.exists) {
        chosen = slug;
        pack = data;
        break;
      }
    }
    if (!chosen) {
      rows.push(unresolvedRow(domain, tried));
      continue;
    }
    const dirName = chosen.split("/").pop();
    const packId = pack.manifest?.packId ?? ledger.get(dirName) ?? ledger.get(chosen) ?? null;
    const chainProbe = findChainProbe(chainProbes, { domain: domain.id, slug: chosen, packId });
    const instance =
      instances.get(domain.id) ?? instances.get(packId) ?? instances.get(chosen) ?? instances.get(dirName) ?? null;
    const row = rowFromPack({
      domain,
      slug: chosen,
      manifest: pack.manifest,
      template: pack.template,
      packId,
      probeExists,
      chainProbe,
      instance,
    });
    const alternates = tried.slice(1).filter((s) => readPack(s)?.exists);
    if (alternates.length) row.alternates = alternates;
    rows.push(row);
  }
  return { schema: "continuous-work-catalog/v1", at: new Date().toISOString(), domains: rows };
}

/**
 * --check 判据：九域一行不少、候选已解析、packId 可解析。
 * requireInstantiated 时追加：模板未实例化（无 fleetId）判红并点名「未实例化 / 未点火」。
 */
export function checkCatalog(catalog, { requireInstantiated = false } = {}) {
  const problems = [];
  const missing = [];
  const rows = Array.isArray(catalog?.domains) ? catalog.domains : [];
  const byId = new Map(rows.map((row) => [row.domain, row]));
  for (const req of REQUIRED_DOMAINS) {
    const row = byId.get(req.id);
    if (!row) {
      missing.push({ id: req.id, label: req.label, reason: "矩阵无该域行" });
      problems.push(`缺域 ${req.label}（${req.id}）：矩阵无该域行`);
      continue;
    }
    if (!row.resolved) {
      const reason = row.gaps?.[0] ?? "无候选";
      missing.push({ id: req.id, label: req.label, reason });
      problems.push(`缺域 ${req.label}（${req.id}）：${reason}`);
      continue;
    }
    if (!row.packId) {
      const reason = `候选 ${row.slug} 无 packId（未铸造/未登记）`;
      missing.push({ id: req.id, label: req.label, reason });
      problems.push(`缺域 ${req.label}（${req.id}）：${reason}`);
      continue;
    }
    if (requireInstantiated && !row.fleetId) {
      problems.push(`未实例化 / 未点火：${req.label}（${req.id} / ${row.slug}）只有模板或能力包，无 fleetId`);
    }
  }
  const present = REQUIRED_DOMAINS.filter((req) => {
    const row = byId.get(req.id);
    return Boolean(row?.resolved && row?.packId);
  }).length;
  const templateOnly = rows.filter((row) => row.templatePresent && !row.instantiated).length;
  const instantiated = rows.filter((row) => row.instantiated).length;
  return {
    ok: problems.length === 0,
    missing,
    problems,
    summary: {
      required: REQUIRED_DOMAINS.length,
      present,
      templateFleetTemplates: rows.filter((row) => row.templatePresent).length,
      packOnly: rows.filter((row) => row.resolved && !row.templatePresent).length,
      templateOnly,
      instantiated,
    },
  };
}

function cell(value, dash = "—") {
  const text = typeof value === "string" ? value : Array.isArray(value) ? value.join(",") : value;
  return text && String(text).trim() ? String(text) : dash;
}

export function formatMatrix(catalog) {
  const lines = [];
  lines.push("domain | packId | fleetId | roles | cron | KPI | probe | verdict");
  lines.push("---|---|---|---|---|---|---|---");
  for (const row of catalog.domains ?? []) {
    const name = `${row.label}（${row.domain}）`;
    const probeText = row.probeReady ? cell(row.probe) : `${cell(row.probe)}（未就绪）`;
    const verdictText = row.verdict ?? (row.chainProbeState ? `未跑（${row.chainProbeState}）` : "未运行");
    lines.push(
      [
        name,
        cell(row.packId),
        cell(row.fleetId),
        cell(row.roles),
        cell(row.cron),
        cell(row.kpi),
        probeText,
        cell(verdictText),
      ].join(" | "),
    );
  }
  const withGaps = (catalog.domains ?? []).filter((row) => (row.gaps ?? []).length > 0);
  if (withGaps.length) {
    lines.push("");
    lines.push("缺口（不假装覆盖）:");
    for (const row of withGaps) {
      lines.push(`  - ${row.label}（${row.domain}）: ${row.gaps.join("; ")}`);
    }
  }
  return lines.join("\n");
}

// ── 真实文件读取层 ─────────────────────────────────────────────────────────

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function makePackReader(fleetRoot) {
  const cache = new Map();
  return (slug) => {
    if (cache.has(slug)) return cache.get(slug);
    const dir = path.join(fleetRoot, slug);
    const manifestPath = path.join(dir, "manifest.json");
    const templatePath = path.join(dir, "template.json");
    const hasManifest = fs.existsSync(manifestPath);
    const hasTemplate = fs.existsSync(templatePath);
    const out = {
      slug,
      exists: hasManifest || hasTemplate,
      manifest: hasManifest ? readJsonFile(manifestPath) : null,
      template: hasTemplate ? readJsonFile(templatePath) : null,
    };
    cache.set(slug, out);
    return out;
  };
}

function resolveFleetRoot(cliValue) {
  const tried = [];
  const candidates = cliValue
    ? [cliValue]
    : [
        process.env.FLEET_PACKS_ROOT,
        process.env.FP_PACKS_ROOT,
        path.resolve(REPO_ROOT, "..", "fleet-packs"),
        path.join(os.homedir(), "finddata", "fleet-packs"),
      ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    const abs = path.resolve(candidate);
    if (tried.includes(abs)) continue;
    tried.push(abs);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) return { root: abs, tried };
  }
  return { root: null, tried };
}

function resolveChainProbes(cliValue) {
  const candidates = [
    cliValue,
    process.env.CHAIN_PROBES_FILE,
    path.resolve(REPO_ROOT, "..", "fd-infra-deploy", "tools", "chain-probes.json"),
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    const json = readJsonFile(path.resolve(candidate));
    if (Array.isArray(json?.probes)) return json.probes;
  }
  return [];
}

function resolveInstances(cliValue) {
  const candidates = [
    cliValue,
    process.env.CONTINUOUS_WORK_INSTANCES,
    path.join(REPO_ROOT, "scripts", "continuous-work-instances.json"),
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    const json = readJsonFile(path.resolve(candidate));
    if (json) return normalizeInstances(json);
  }
  return new Map();
}

function parseArgs(argv) {
  const out = {
    check: false,
    requireInstantiated: false,
    json: false,
    selftest: false,
    fleetRoot: null,
    chainProbes: null,
    instances: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") out.check = true;
    else if (arg === "--require-instantiated") out.requireInstantiated = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--selftest") out.selftest = true;
    else if (arg === "--fleet-root") out.fleetRoot = argv[++i] ?? null;
    else if (arg === "--chain-probes") out.chainProbes = argv[++i] ?? null;
    else if (arg === "--instances") out.instances = argv[++i] ?? null;
  }
  return out;
}

// ── 自证（纯判据，不触盘）───────────────────────────────────────────────────

function fixtureTemplate({ cron = "0 9 * * *", kpi = "reports" } = {}) {
  return {
    fleet: {
      name: "夹具集群",
      members: [
        {
          ref: "a",
          title: "主编位",
          cadence: { cron, tz: "Asia/Shanghai" },
          kpiSlots: [{ key: kpi, label: "报数", unit: "条" }],
        },
      ],
      orchestration: { mode: "schedule", edges: [{ kind: "trigger", from: `cron(${cron})`, to: "a" }] },
    },
  };
}

export function selftest() {
  const checks = [];
  const check = (name, ok) => checks.push({ name, ok: Boolean(ok) });

  // 台账解析：机器台账行 + 中文括号 slug 行
  const ledger = parsePackIdLedger(
    [
      "| erp-billing-fleet | `JYQw9Hmp2w0dreu5xSebqA` | v2 | erp/erp-billing-fleet |",
      "| 承诺市场·需求方（commitment-market-owner） | `sZCzVC4Jg6NOdg5JfdPFdQ` | v3 | 2026-12-06 | 备注 | 源头 commitment/commitment-market-owner/ |",
      "| 未铸造包 | 未铸造 | — | foo/bar |",
    ].join("\n"),
  );
  check("台账解析机器行", ledger.get("erp-billing-fleet") === "JYQw9Hmp2w0dreu5xSebqA");
  check("台账解析中文括号 slug 行", ledger.get("commitment-market-owner") === "sZCzVC4Jg6NOdg5JfdPFdQ");
  check("未铸造行不产生 packId", !ledger.has("未铸造包"));

  const fullLedger = new Map(REQUIRED_DOMAINS.map((d, i) => [d.candidates[0].split("/").pop(), `PACKID_${i}`]));
  const makeCatalog = ({ overrides = {}, instances = new Map(), ledgerOverride = fullLedger } = {}) => {
    const slowTemplate = fixtureTemplate();
    const readPack = (slug) => {
      if (Object.prototype.hasOwnProperty.call(overrides, slug)) return overrides[slug];
      if (slug.includes("content-studio") || slug.includes("edu-watch-fleet") || slug.includes("commitment-market")) {
        return { slug, exists: true, manifest: { name: "纯能力包" }, template: null };
      }
      return { slug, exists: true, manifest: { name: "舰队模板包" }, template: slowTemplate };
    };
    return buildCatalog({ ledger: ledgerOverride, readPack, probeExists: false, chainProbes: [], instances });
  };

  // 绿：九域齐全
  const green = makeCatalog();
  const greenCheck = checkCatalog(green);
  check("九域齐全绿", greenCheck.ok && greenCheck.summary.present === 9);
  check("纯能力包不冒充模板舰队", green.domains.some((r) => r.domain === "video-creation" && !r.templatePresent && r.gaps.some((g) => g.includes("无 fleet 模板"))));
  check("模板舰队缺口如实列出未实例化", green.domains.some((r) => r.domain === "erp" && r.gaps.some((g) => g.includes("未实例化"))));
  check("角色/cron/KPI 从真形状提取", (() => {
    const erp = green.domains.find((r) => r.domain === "erp");
    return erp.roles.includes("主编位") && erp.cron.includes("0 9 * * *") && erp.kpi.includes("reports");
  })());

  // 红：缺一域必点域名
  const missingVideo = makeCatalog({
    overrides: { "marketing/content-studio": { slug: "marketing/content-studio", exists: false, manifest: null, template: null } },
  });
  const missingVideoCheck = checkCatalog(missingVideo);
  check(
    "缺视频域必红且点名",
    !missingVideoCheck.ok && missingVideoCheck.problems.some((p) => p.includes("缺域 视频") && p.includes("video-creation")),
  );

  // 红：候选在但 packId 未铸造必点名
  const noPackId = (() => {
    const ledgerMinus = new Map([...fullLedger].filter(([k]) => k !== "statute-update-fleet"));
    return makeCatalog({ ledgerOverride: ledgerMinus });
  })();
  const noPackIdCheck = checkCatalog(noPackId);
  check(
    "缺 packId 必红且点名法律域",
    !noPackIdCheck.ok && noPackIdCheck.problems.some((p) => p.includes("法律") && p.includes("packId")),
  );

  // 模板未点火：--check 过，但 --require-instantiated 必须红并点名
  const reqCheck = checkCatalog(green, { requireInstantiated: true });
  check(
    "模板未点火：require-instantiated 必红点名未实例化",
    !reqCheck.ok && reqCheck.problems.some((p) => p.includes("未实例化") && p.includes("未点火")),
  );
  const inst = normalizeInstances({
    instances: REQUIRED_DOMAINS.map((d) => ({ domain: d.id, fleetId: `fleet-${d.id}`, verdict: "pass" })),
  });
  const instantiated = makeCatalog({ instances: inst });
  const instCheck = checkCatalog(instantiated, { requireInstantiated: true });
  check("九域都有 instance 记录时 require-instantiated 绿", instCheck.ok && instCheck.summary.instantiated === 9);

  // 占位 cron 如实标缺口
  const placeholder = buildCatalog({
    ledger: fullLedger,
    readPack: () => ({ slug: "tide/tide-coding-fleet", exists: true, manifest: { name: "模板" }, template: fixtureTemplate({ cron: PLACEHOLDER_CRON }) }),
    probeExists: false,
    chainProbes: [],
    instances: new Map(),
  });
  check(
    "占位 cron 标缺口",
    placeholder.domains[0].gaps.some((g) => g.includes("占位 cron")),
  );

  const failed = checks.filter((c) => !c.ok);
  for (const c of checks) {
    if (!c.ok) console.error(`  ✗ ${c.name}`);
  }
  console.log(failed.length === 0 ? `SELFTEST PASS (${checks.length}/${checks.length})` : `SELFTEST FAIL (${checks.length - failed.length}/${checks.length})`);
  return failed.length === 0 ? 0 : 1;
}

// ── CLI 入口 ─────────────────────────────────────────────────────────────────

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selftest) return selftest();

  const { root: fleetRoot, tried } = resolveFleetRoot(args.fleetRoot);
  if (!fleetRoot) {
    console.error(`continuous-work-catalog: fleet-packs 根不可用（已试：${tried.join(", ")}）— 判不出`);
    return 2;
  }
  let readme = null;
  try {
    readme = fs.readFileSync(path.join(fleetRoot, "README.md"), "utf8");
  } catch {
    console.error(`continuous-work-catalog: ${fleetRoot}/README.md packId 台账不可读 — 判不出`);
    return 2;
  }
  const ledger = parsePackIdLedger(readme);
  const chainProbes = resolveChainProbes(args.chainProbes);
  const instances = resolveInstances(args.instances);
  const probeExists = fs.existsSync(path.join(REPO_ROOT, "scripts", "probe-continuous-work.mjs"));
  const catalog = buildCatalog({
    ledger,
    readPack: makePackReader(fleetRoot),
    probeExists,
    chainProbes,
    instances,
  });
  const check = checkCatalog(catalog, { requireInstantiated: args.requireInstantiated });
  const output = { ...catalog, fleetRoot, check };

  if (args.json) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    console.log(formatMatrix(catalog));
    console.log("");
    console.log(
      `汇总: 九域候选 ${check.summary.present}/${check.summary.required} 在册；` +
        `模板舰队 ${check.summary.templateFleetTemplates}；仅能力包 ${check.summary.packOnly}；` +
        `已实例化 ${check.summary.instantiated}；模板未点火 ${check.summary.templateOnly}`,
    );
  }

  if (!args.check) return 0;
  if (check.ok) {
    if (!args.json) console.log(`CHECK OK: nine-domains-present (${check.summary.present}/${check.summary.required})`);
    return 0;
  }
  if (args.json) {
    for (const p of check.problems) console.error(`CHECK FAIL: ${p}`);
  } else {
    console.error(`CHECK FAIL: ${check.problems.join("; ")}`);
  }
  return 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = main();
}