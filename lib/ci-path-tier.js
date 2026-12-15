// lib/ci-path-tier.js —— ci-path-tiered-gates 1.1 改动路径分档纯函数。
//
// 病（proposal 2026-12-16）：3 个纯数据 JSON 改动触发 paas 全量 CI
// （1672 测试文件 / 8 unit 分片 / 4 e2e 分片 / ~30 分钟）。这里按改动面给
// push 级 CI 分级，但**只做白名单式收窄、fail-closed**：
//   - data：全部命中白名单位置（packs/、openspec/、根 market-catalog.json）
//     且扩展名为 .json / .yaml → suites: ["gates", "pack-contracts"]
//   - docs：全部 *.md → suites: ["lint"]
//   - code：其余（含任何无法分类的路径、混合面中最重者）→ suites: ["all"]
// 档位权重 code > data > docs，混合按最重者；空集合 / 非法输入一律 code。
// 本模块只做纯计算，不做任何 IO；真实 diff 读取在 scripts/ci-tiered-plan.mjs。

/** 各档位固定子集：数组每次返回副本，调用方改不脏常量。 */
const TIER_SUITES = Object.freeze({
  data: Object.freeze(["gates", "pack-contracts"]),
  docs: Object.freeze(["lint"]),
  code: Object.freeze(["all"]),
});

const TIER_WEIGHT = Object.freeze({ docs: 1, data: 2, code: 3 });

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

function classifyPath(raw) {
  const p = normalizePath(raw);
  if (p === null) return "code"; // 不可分类路径 fail-closed
  if (isDataPath(p)) return "data";
  if (isDocsPath(p)) return "docs";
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