// ── config-double-entry-parity.test.mjs ─────────────────────────────────────
//
// `/api/config` 有两份实现，这是 gateway 注释里写明的 multi-entrypoint 陷阱：
//
//   1. `gateway/index.js`      —— 匿名可读（登录前 / 还没有 cell 的客户端）
//   2. `server/routes/misc.js` —— 认证后由 cell 应答（品牌存储 + 身份态）
//
// 事故史（都在这两份文件的行内注释里）：
//   · `ownerInbox` —— 只加在 cell 版，托管部署的三个客户端看不到收件箱；
//   · `meeting`    —— 只加在 cell 版，登录前 boot 读到 null，/meetings/:id 死点击；
//   · `tideBoardUrl` —— 2026-12-11 第三次单边漏字段（tide-board-runtime-config）。
//
// 为什么不是「跑一遍服务器核字段」：两份实现分别属于网关与 cell，起服务要环境；
// 这里只解析两份源码的 `res.json({...})` 字段名集合（轻量词法扫描：跳字符串/
// 注释/嵌套括号），把「哪些部署级字段必须两边同存」固化成显式清单。新增字段
// 没有分类会直接点名报错——这就是防回潮的机制本身。
//
// 负例不真改文件：用 fixture 字符串（必要时落一座临时小树）把 gateway 版改坏，
// 断言判据变红并点名缺失字段。
//
//   node --test test/config-double-entry-parity.test.mjs
//
// 判据边界：只判字段「在不在」，不判值（gateway 的 documentsEnabled 恒 true、
// cell 的取 db.isDbReady()，语义差异是既有设计，不属本测试范围）。

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GATEWAY_FILE = path.join("gateway", "index.js");
const CELL_FILE = path.join("server", "routes", "misc.js");
const ROUTE_PATH = "/api/config";

// ── 显式清单：cell 版有的部署级字段，gateway 匿名版必须同存 ──────────────────
//
// 部署级 = 换了用户也不变、且匿名面（登录前 boot / 无 cell 的客户端）可能读到。
// 新增一个部署级字段时：先看它在不在 cell 的 res.json 里，再把它写进 gateway 的
// res.json，最后把名字加到这里——三处都动，测试才绿。
export const DEPLOYMENT_PARITY_FIELDS = Object.freeze([
  "documentsEnabled",
  "zhiyuEnabled",
  "kernel",
  "packMarketplace",
  "assistantName",
  "companyName",
  "brandIconUrl",
  "loginFooterText",
  "loginHero",
  "capabilities",
  "meeting",
  "tideBoardUrl",
]);

// capabilities 里的能力位是嵌套对象，同样两边都要有（ownerInbox 就是漏在这里）。
export const DEPLOYMENT_PARITY_NESTED = Object.freeze({
  capabilities: Object.freeze(["devicePairing", "ownerInbox"]),
});

// 嵌套能力位的「仅认证面」豁免，格式 `${container}.${key}`。目前没有：
// capabilities 的每一位都必须两边同存，新增一位没双写会点名。
export const CELL_ONLY_NESTED = Object.freeze({});

// cell 版独有的字段：只被认证后的界面读（侧栏/编辑器/copilot 坞/设置页），
// 匿名登录前应答今天不需要它们。若某个字段开始被登录前 surface 读取，把它从
// 这里移到 DEPLOYMENT_PARITY_FIELDS，并写进 gateway 的 res.json——否则就是
// ownerInbox/meeting/tideBoardUrl 同款死点击。
export const CELL_ONLY_FIELDS = Object.freeze({
  memoryEnabled: "memory 面在认证后的 Sidebar 才读",
  roles: "按身份解析的角色分配",
  resolvedLayout: "按身份解析的导航布局",
  voice: "composer 的语音入口，认证后才挂载",
  lineBoardsEnabled: "line-board 路由，认证后才挂载",
  copilotEnabled: "copilot 坞开关，认证后才挂载",
  copilotCards: "copilot 卡片解析，认证后才挂载",
  chatRetention: "保留策略的运维状态，设置页才读",
});

// ── 源码解析：res.json({...}) 的字段名 ──────────────────────────────────────

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 跳到下一个非空白、非注释字符。 */
function skipTrivia(source, start) {
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    break;
  }
  return i;
}

/** 字符串字面量的结束位置（返回闭引号之后）。支持 \ 转义。 */
function stringEnd(source, start) {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  throw new Error(`unterminated string literal at offset ${start}`);
}

const isIdentStart = (ch) => /[A-Za-z_$]/.test(ch);
const isIdentPart = (ch) => /[A-Za-z0-9_$]/.test(ch);

/**
 * 扫描一个对象字面量，返回顶层键与每个键的值起点。
 *
 * 词法级实现，不引 parser：括号深度决定「这是不是顶层逗号」，字符串/注释整体
 * 跳过。IIFE 值（cell 的 voice / copilotCards）里的对象键不会泄漏到顶层。
 */
export function scanObjectLiteral(source, start) {
  if (source[start] !== "{") throw new Error(`scanObjectLiteral: expected "{" at offset ${start}`);
  const fields = [];
  let i = start;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let expectKey = false;
  const atTop = () => brace === 1 && paren === 0 && bracket === 0;

  while (i < source.length) {
    i = skipTrivia(source, i);
    if (i >= source.length) break;
    const ch = source[i];

    if (ch === '"' || ch === "'" || ch === "`") {
      const end = stringEnd(source, i);
      if (atTop() && expectKey) {
        // 引号键（"foo": ...）
        const key = source.slice(i + 1, end - 1);
        const after = skipTrivia(source, end);
        if (source[after] === ":") {
          const valueStart = skipTrivia(source, after + 1);
          fields.push({ key, valueStart });
          expectKey = false;
          i = valueStart;
          continue;
        }
      }
      i = end;
      continue;
    }

    if (ch === "{") {
      brace += 1;
      i += 1;
      if (brace === 1) expectKey = true;
      continue;
    }
    if (ch === "}") {
      brace -= 1;
      i += 1;
      if (brace === 0) return { fields, end: i };
      continue;
    }
    if (ch === "(") {
      paren += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      paren -= 1;
      i += 1;
      continue;
    }
    if (ch === "[") {
      bracket += 1;
      i += 1;
      continue;
    }
    if (ch === "]") {
      bracket -= 1;
      i += 1;
      continue;
    }
    if (ch === ",") {
      if (atTop()) expectKey = true;
      i += 1;
      continue;
    }

    if (atTop() && expectKey && isIdentStart(ch)) {
      let j = i + 1;
      while (j < source.length && isIdentPart(source[j])) j += 1;
      const key = source.slice(i, j);
      const after = skipTrivia(source, j);
      if (source[after] === ":") {
        const valueStart = skipTrivia(source, after + 1);
        fields.push({ key, valueStart });
        expectKey = false;
        i = valueStart;
        continue;
      }
      i = j;
      continue;
    }

    i += 1;
  }

  throw new Error(`scanObjectLiteral: unterminated object literal at offset ${start}`);
}

/**
 * 解析一个文件里 `app.get(routePath, ...)` 的 `res.json({...})` 负载。
 * 返回 { fields: string[], nested: Map<string, string[]> }。
 */
export function parseConfigRouteSource(source, routePath = ROUTE_PATH) {
  const routeRe = new RegExp(`app\\.get\\(\\s*(["'\`])${escapeRegExp(routePath)}\\1\\s*,`);
  const route = routeRe.exec(source);
  if (!route) throw new Error(`no app.get("${routePath}") route found`);

  const jsonRe = /res\.json\(\s*\{/g;
  jsonRe.lastIndex = route.index + route[0].length;
  const json = jsonRe.exec(source);
  if (!json) throw new Error(`app.get("${routePath}") has no res.json({...}) payload`);

  const braceIndex = json.index + json[0].length - 1;
  const object = scanObjectLiteral(source, braceIndex);
  const nested = new Map();
  for (const field of object.fields) {
    if (source[field.valueStart] === "{") {
      nested.set(
        field.key,
        scanObjectLiteral(source, field.valueStart).fields.map((f) => f.key),
      );
    }
  }
  return { fields: object.fields.map((f) => f.key), nested };
}

/** 读一个仓树里的两份实现并解析。 */
export function readConfigSources(root) {
  const gatewaySource = readFileSync(path.join(root, GATEWAY_FILE), "utf8");
  const cellSource = readFileSync(path.join(root, CELL_FILE), "utf8");
  return { gatewaySource, cellSource };
}

/** 读真仓（或 fixture 树）并返回两份解析结果 + 判据。 */
export function checkRepoParity(root) {
  const { gatewaySource, cellSource } = readConfigSources(root);
  const gateway = parseConfigRouteSource(gatewaySource);
  const cell = parseConfigRouteSource(cellSource);
  return {
    gatewaySource,
    cellSource,
    gateway,
    cell,
    verdict: judgeConfigParity({ gateway, cell }),
  };
}

// ── 判据 ────────────────────────────────────────────────────────────────────

/**
 * 两份 /api/config 的字段集合判据。
 *
 * 红的四类，都点名：
 *   · 清单字段缺失（gateway 或 cell 单边删了）；
 *   · 嵌套能力位缺失（capabilities.ownerInbox 这类）；
 *   · 嵌套能力位新增未双写（cell 单边加了新能力位）；
 *   · 未分类的新字段（cell 加了没双写 / gateway 加了没进清单）。
 */
export function judgeConfigParity({ gateway, cell }) {
  const gatewayFields = new Set(gateway.fields);
  const cellFields = new Set(cell.fields);

  const missingInGateway = DEPLOYMENT_PARITY_FIELDS.filter((f) => !gatewayFields.has(f));
  const missingInCell = DEPLOYMENT_PARITY_FIELDS.filter((f) => !cellFields.has(f));

  const nestedMissingInGateway = [];
  const nestedMissingInCell = [];
  const unclassifiedNestedCell = [];
  for (const [container, keys] of Object.entries(DEPLOYMENT_PARITY_NESTED)) {
    const gatewayNested = new Set(gateway.nested.get(container) ?? []);
    const cellNested = new Set(cell.nested.get(container) ?? []);
    for (const key of keys) {
      if (!gatewayFields.has(container) || !gatewayNested.has(key)) {
        nestedMissingInGateway.push(`${container}.${key}`);
      }
      if (!cellFields.has(container) || !cellNested.has(key)) {
        nestedMissingInCell.push(`${container}.${key}`);
      }
    }
    // 反向：cell 的能力位新增了却没双写，点名（ownerInbox 同款事故的泛化）。
    for (const key of cellNested) {
      if (!keys.includes(key) && !Object.hasOwn(CELL_ONLY_NESTED, `${container}.${key}`)) {
        unclassifiedNestedCell.push(`${container}.${key}`);
      }
    }
  }

  const unclassifiedCell = cell.fields.filter(
    (f) => !DEPLOYMENT_PARITY_FIELDS.includes(f) && !Object.hasOwn(CELL_ONLY_FIELDS, f),
  );
  const unclassifiedGateway = gateway.fields.filter((f) => !DEPLOYMENT_PARITY_FIELDS.includes(f));

  const ok =
    missingInGateway.length === 0 &&
    missingInCell.length === 0 &&
    nestedMissingInGateway.length === 0 &&
    nestedMissingInCell.length === 0 &&
    unclassifiedNestedCell.length === 0 &&
    unclassifiedCell.length === 0 &&
    unclassifiedGateway.length === 0;

  return {
    ok,
    missingInGateway,
    missingInCell,
    nestedMissingInGateway,
    nestedMissingInCell,
    unclassifiedNestedCell,
    unclassifiedCell,
    unclassifiedGateway,
  };
}

/** 人话错误：每个红点都写「缺什么、去哪补、另一个清单在哪」。 */
export function formatParityProblems(problems) {
  const lines = [];
  if (problems.missingInGateway.length > 0) {
    lines.push(
      `gateway/index.js 的匿名 /api/config 缺部署级字段: ${problems.missingInGateway.join(", ")}` +
        ` —— cell 版（server/routes/misc.js）已有，补进 gateway 的 res.json（登录前 boot 只读这一份）`,
    );
  }
  if (problems.missingInCell.length > 0) {
    lines.push(
      `server/routes/misc.js 的 /api/config 缺契约字段: ${problems.missingInCell.join(", ")}` +
        ` —— 字段若已下线，同步删掉 DEPLOYMENT_PARITY_FIELDS 里的条目`,
    );
  }
  if (problems.nestedMissingInGateway.length > 0) {
    lines.push(`gateway 匿名版缺嵌套能力位: ${problems.nestedMissingInGateway.join(", ")}`);
  }
  if (problems.nestedMissingInCell.length > 0) {
    lines.push(`cell 版缺嵌套能力位: ${problems.nestedMissingInCell.join(", ")}`);
  }
  if (problems.unclassifiedNestedCell.length > 0) {
    lines.push(
      `cell 版新增了未双写的嵌套能力位: ${problems.unclassifiedNestedCell.join(", ")}` +
        ` —— 加入 DEPLOYMENT_PARITY_NESTED 并写进 gateway；仅认证面 → 加入 CELL_ONLY_NESTED`,
    );
  }
  if (problems.unclassifiedCell.length > 0) {
    lines.push(
      `cell 版新增了未分类字段: ${problems.unclassifiedCell.join(", ")}` +
        ` —— 部署级 → 加入 DEPLOYMENT_PARITY_FIELDS 并写进 gateway；仅认证面使用 → 加入 CELL_ONLY_FIELDS 并写明原因`,
    );
  }
  if (problems.unclassifiedGateway.length > 0) {
    lines.push(
      `gateway 匿名版新增了未分类字段: ${problems.unclassifiedGateway.join(", ")}` +
        ` —— 确认 cell 版同存后加入 DEPLOYMENT_PARITY_FIELDS`,
    );
  }
  return lines.length > 0 ? lines.join("\n") : "ok: 两份 /api/config 的部署级字段集合一致";
}

// ── 测试 ────────────────────────────────────────────────────────────────────

test("真仓：gateway 匿名 /api/config 带齐 cell 版的全部部署级字段", () => {
  const { gateway, verdict } = checkRepoParity(REPO);
  assert.equal(verdict.ok, true, formatParityProblems(verdict));

  // 三次真实事故各钉一针：清单被悄悄缩水也会红。
  assert.ok(
    gateway.fields.includes("tideBoardUrl"),
    "tideBoardUrl 必须在 gateway 匿名应答里（2026-12-11 第三次单边漏字段）",
  );
  assert.ok(gateway.fields.includes("meeting"), "meeting 必须在 gateway 匿名应答里（/meetings/:id 死点击）");
  assert.deepEqual(
    gateway.nested.get("capabilities"),
    ["devicePairing", "ownerInbox"],
    "capabilities 的 ownerInbox 必须与 cell 同存（收件箱在托管部署对三端不可见）",
  );
});

test("红例：gateway 版删掉 tideBoardUrl → 判红并点名（临时小树，真读真解析）", () => {
  const { gatewaySource, cellSource } = readConfigSources(REPO);
  const brokenGateway = gatewaySource.replace(/\n[ \t]*tideBoardUrl:[^\n]*\n/, "\n");
  assert.notEqual(brokenGateway, gatewaySource, "fixture 前置：今天的 gateway 必须真的声明了 tideBoardUrl");

  const root = mkdtempSync(path.join(tmpdir(), "config-double-entry-"));
  try {
    mkdirSync(path.join(root, "gateway"), { recursive: true });
    mkdirSync(path.join(root, "server", "routes"), { recursive: true });
    writeFileSync(path.join(root, GATEWAY_FILE), brokenGateway);
    writeFileSync(path.join(root, CELL_FILE), cellSource);

    const { verdict } = checkRepoParity(root);
    assert.equal(verdict.ok, false, "gateway 少了 cell 版已有的部署级字段，判据必须红");
    assert.deepEqual(verdict.missingInGateway, ["tideBoardUrl"]);
    assert.match(formatParityProblems(verdict), /tideBoardUrl/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("红例：gateway 的 capabilities 删掉 ownerInbox → 嵌套能力位点名", () => {
  const { gatewaySource, cellSource } = readConfigSources(REPO);
  const brokenGateway = gatewaySource.replace("ownerInbox: true", "");
  assert.notEqual(brokenGateway, gatewaySource, "fixture 前置：gateway 的 capabilities 必须真的声明了 ownerInbox");

  const verdict = judgeConfigParity({
    gateway: parseConfigRouteSource(brokenGateway),
    cell: parseConfigRouteSource(cellSource),
  });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.nestedMissingInGateway, ["capabilities.ownerInbox"]);
});

test("红例：cell 的 capabilities 新增能力位没双写 → 嵌套点位名", () => {
  const { gatewaySource, cellSource } = readConfigSources(REPO);
  const anchor = "capabilities: { devicePairing: Boolean(process.env.MP_TOKEN_SECRET), ownerInbox: true },";
  const brokenCell = cellSource.replace(
    anchor,
    "capabilities: { devicePairing: Boolean(process.env.MP_TOKEN_SECRET), ownerInbox: true, newCapability: true },",
  );
  assert.notEqual(brokenCell, cellSource, "fixture 前置：cell 的 capabilities 必须仍是这两个能力位");

  const verdict = judgeConfigParity({
    gateway: parseConfigRouteSource(gatewaySource),
    cell: parseConfigRouteSource(brokenCell),
  });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.unclassifiedNestedCell, ["capabilities.newCapability"]);
  assert.match(formatParityProblems(verdict), /capabilities\.newCapability/);
});

test("红例：cell 新增字段没双写 → 未分类字段点名", () => {
  const { gatewaySource, cellSource } = readConfigSources(REPO);
  const brokenCell = cellSource.replace(
    "chatRetention: chatRetentionStatus(),",
    "chatRetention: chatRetentionStatus(),\n      brandNewDeploymentKnob: true,",
  );
  assert.notEqual(brokenCell, cellSource, "fixture 前置：cell 的 res.json 必须仍以 chatRetention 收尾");

  const verdict = judgeConfigParity({
    gateway: parseConfigRouteSource(gatewaySource),
    cell: parseConfigRouteSource(brokenCell),
  });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.unclassifiedCell, ["brandNewDeploymentKnob"]);
  assert.match(formatParityProblems(verdict), /brandNewDeploymentKnob/);
});

test("红例：gateway 新增字段没进清单 → 未分类字段点名", () => {
  const { gatewaySource, cellSource } = readConfigSources(REPO);
  const brokenGateway = gatewaySource.replace(
    "documentsEnabled: true,",
    "documentsEnabled: true,\n    mysteryKnob: 1,",
  );
  assert.notEqual(brokenGateway, gatewaySource, "fixture 前置：gateway 必须仍以 documentsEnabled 开头");

  const verdict = judgeConfigParity({
    gateway: parseConfigRouteSource(brokenGateway),
    cell: parseConfigRouteSource(cellSource),
  });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.unclassifiedGateway, ["mysteryKnob"]);
});

test("解析器：IIFE 值里的对象键不泄漏到顶层", () => {
  const { cell } = checkRepoParity(REPO);
  assert.deepEqual(cell.nested.get("capabilities"), ["devicePairing", "ownerInbox"]);
  assert.ok(cell.fields.includes("voice"), "voice 是顶层字段");
  assert.ok(!cell.fields.includes("enabled"), "voice 的 return { enabled, ttsFormat } 是值内部对象，不是顶层字段");
  assert.ok(!cell.fields.includes("ttsFormat"));
});
