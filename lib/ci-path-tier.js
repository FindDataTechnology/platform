// lib/ci-path-tier.js —— ci-path-tiered-gates 1.1 改动路径分档纯函数。
//
// 病（proposal 2026-12-16）：3 个纯数据 JSON 改动触发 paas 全量 CI
// （1672 测试文件 / 8 unit 分片 / 4 e2e 分片 / ~30 分钟）。这里按改动面给
// push 级 CI 分级，但**只做白名单式收窄、fail-closed**：
//   - data：全部命中白名单位置（packs/、openspec/、根 market-catalog.json）
//     且扩展名为 .json / .yaml → suites: ["gates", "pack-contracts"]
//   - docs：全部 *.md → suites: ["lint"]
//   - area：全部落在 tide / facet 自己的面 → suites: ["gates"]，
//     run_unit: ["tide-facet"]（只跑 tide+facet 测试子集，不骑 paas 全量）
//   - code：其余（含任何无法分类的路径、混合面中最重者）→ suites: ["all"]
// 档位权重 code > area > data > docs，混合按最重者；空集合 / 非法输入一律 code。
// 2026-12-20 巡检 #24 例外热补（用户：tide 的 CI 跑 tide+facet 就行，不该老跑全仓
// paas 才过）：补 area 档。白名单 = facet/ 全目录 + 文件名含 tide 的（scripts/tide-*、
// lib/tide-*、server/tide-*、test-tide-*）+ tide 核心的 wave-ledger/harness-*。
// 任何不在白名单里的路径仍 fail-closed 到 code。
// 本模块只做纯计算，不做任何 IO；真实 diff 读取在 scripts/ci-tiered-plan.mjs。

/** 各档位固定子集：数组每次返回副本，调用方改不脏常量。 */
const TIER_SUITES = Object.freeze({
  data: Object.freeze(["gates", "pack-contracts"]),
  docs: Object.freeze(["lint"]),
  area: Object.freeze(["gates"]),
  code: Object.freeze(["all"]),
});

const TIER_WEIGHT = Object.freeze({ docs: 1, data: 2, area: 3, code: 4 });

/** 数据面白名单：仅这三个位置（别处 .json/.yaml 一律 code，不缩面）。 */
const DATA_DIR_PREFIXES = ["packs/", "openspec/"];
const DATA_EXACT_FILES = new Set(["market-catalog.json"]);

function normalizePath(raw) {
  if (typeof raw !== "string") return null;
  let p = raw.trim().replace(/\\/g, "/");
  if (!p) return null;
  while (p.startsWith("./")) p = p.slice(2);
  if (!p || p.startsWith("/")) return null;
  // 路径穿越 / 空段 / 反向上跳：无法证明落在白名单目录里 → 不可分类。
  const segments = p.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  return p;
}

function isDataPath(p) {
  if (!/\.(json|yaml)$/.test(p)) return false;
  if (DATA_EXACT_FILES.has(p)) return true;
  return DATA_DIR_PREFIXES.some((prefix) => p.startsWith(prefix) && p.length > prefix.length);
}

function isDocsPath(p) {
  return /\.md$/.test(p);
}

/**
 * tide/facet 自己的面（area 档白名单）：
 *   · facet/ 全目录（facet 包、facet/cli、facet/web…）
 *   · 文件名含 tide 的（scripts/tide-run-backlog.mjs、lib/tide-*.js、
 *     server/tide-dispatch.js、scripts/test-tide-*.mjs…）
 *   · tide 核心但名里无 tide 的：lib/wave-ledger.js、lib/harness-*.js
 * 其余一律不缩面（仍是 code）。
 */
export function isAreaPath(raw) {
  const p = normalizePath(raw);
  if (p === null) return false;
  if (p.startsWith("facet/")) return true;
  const base = p.split("/").pop() ?? "";
  if (/tide/i.test(base)) return true;
  if (base === "wave-ledger.js") return true;
  if (/^harness-[a-z0-9-]+\.(js|json)$/i.test(base)) return true;
  return false;
}

function classifyPath(raw) {
  const p = normalizePath(raw);
  if (p === null) return "code"; // 不可分类路径 fail-closed
  if (isDataPath(p)) return "data";
  if (isDocsPath(p)) return "docs";
  if (isAreaPath(p)) return "area";
  return "code";
}

function resultOf(tier) {
  return { tier, suites: [...TIER_SUITES[tier]] };
}

/**
 * tierOf(changedFiles) → { tier: "data"|"docs"|"code", suites: string[] }
 *
 * 混合面按最重者（任一 code / 不可分类项 → code + ["all"]）；
 * 无法分类的路径（未知目录、根级二进制、非法输入）→ code，不缩面。
 */
export function tierOf(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return resultOf("code");
  }
  let heaviest = "docs";
  for (const file of changedFiles) {
    const tier = classifyPath(file);
    if (TIER_WEIGHT[tier] > TIER_WEIGHT[heaviest]) heaviest = tier;
    if (heaviest === "code") return resultOf("code"); // fail-closed 提前收敛
  }
  return resultOf(heaviest);
}