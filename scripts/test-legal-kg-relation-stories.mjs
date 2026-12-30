#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario (bare run exits 0); invoked by change acceptance.yaml, not by unit shards
// data-ontology 蓝图 us-ont-kg-relation-query 的 3 条场景判据（openspec: legal-kg-relation-query-evidence）。
//
// 证据源两层：
//   1. openspec/changes/[archive/<date>-]legal-kg-relation-query-evidence/evidence/fd-text-core-mcp-2026-12-28.json
//      —— 从 fd-prod 的 fd-text-core pod（镜像 sha-de5be63，服务版本 4.2.11）经
//      streamable HTTP MCP（127.0.0.1:8000/mcp）只读实测抓取的 tools/list 与 17 条
//      tools/call 原始回执（2026-12-27 原抓取回执未随 pkt-022 入库，2026-12-28 收尾归档时
//      从同镜像线上 pod 只读重抓冻结；含 missing_graph 分支的部署镜像内进程 fake-backend
//      契约探针）。凭证不入回执。
//   2. 本仓声明面：web/public/domains.json 与 facet/web/public/domains.json 的 data-ontology 条目、
//      market-catalog.json 的 fd-text-core 在册声明。
//
// 退出码：0=pass｜1=fail（具名）｜2=未知 story/scenario
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORY = "us-ont-kg-relation-query";
const CHANGE_ID = "legal-kg-relation-query-evidence";
const RECEIPT_REL = "evidence/fd-text-core-mcp-2026-12-28.json";

// 归档后 change 目录移入 openspec/changes/archive/<YYYY-MM-DD>-<id>/；先找活跃路径，
// 再退到 archive 下同 id 的最新一份，保证归档前后判据都能离线复跑。
const resolveReceiptAbs = () => {
  const candidates = [path.join(ROOT, "openspec/changes", CHANGE_ID, RECEIPT_REL)];
  try {
    const archDir = path.join(ROOT, "openspec/changes/archive");
    const hits = readdirSync(archDir)
      .filter((n) => n.endsWith(`-${CHANGE_ID}`))
      .sort()
      .reverse()
      .map((n) => path.join(archDir, n, RECEIPT_REL))
      .filter((p) => existsSync(p));
    candidates.push(...hits);
  } catch {
    // archive 目录不存在时只查活跃路径
  }
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
};

const EXPECTED_KG_TOOLS = [
  "kg_citing",
  "kg_facts_as_of",
  "kg_overruled_by",
  "kg_related",
  "kg_search_facts",
  "kg_walk",
];
// 与 fd-text-core kg_lane/query.py 的 CITING_KEYWORDS / OVERRULE_KEYWORDS 同口径
const CITING_KEYWORDS = [
  "适用", "依据", "引用", "参照", "援引", "引据", "援用",
  "cites", "cite", "applies", "apply", "applies_law", "references", "refers_to",
];
const OVERRULE_KEYWORDS = [
  "推翻", "废止", "失效", "取代", "替代", "修订", "变更", "撤销", "废除",
  "overrule", "supersede", "superseded", "repeal", "revoke", "amend", "replace",
];

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  // unit shard 会按 test-*.mjs 命名收进套件并无参运行：那不是失败。
  process.exit(0);
}

class ProbeError extends Error {}
const must = (cond, msg) => {
  if (!cond) throw new ProbeError(msg);
};

const readJson = (rel) => {
  try {
    return JSON.parse(readFileSync(path.join(ROOT, rel), "utf8"));
  } catch (e) {
    throw new ProbeError(`读不出 ${rel}（${e?.message ?? e}）— 判不出`);
  }
};

// ── 纯谓词（正例与负例自证共用同一套）────────────────────────────────────────

const matchesKeyword = (fact, keywords) => {
  const text = `${fact?.relation ?? ""} ${fact?.fact ?? ""}`.toLowerCase();
  return keywords.some((k) => text.includes(k.toLowerCase()));
};

const isIsoOrNull = (v) => v === null || (
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v))
);

const hasProvenanceTriple = (fact) => {
  if (!Array.isArray(fact?.provenance) || fact.provenance.length === 0) return false;
  return fact.provenance.every((p) => {
    if (!p || typeof p !== "object") return false;
    const keys = Object.keys(p).sort().join(",");
    if (keys !== "as_of,source,stable_id") return false;
    return ["source", "stable_id", "as_of"].every(
      (k) => typeof p[k] === "string" && p[k].trim().length > 0,
    );
  });
};

const hasValidityKeys = (fact) => !!fact && ["valid_at", "invalid_at", "expired_at"].every(
  (k) => Object.hasOwn(fact, k) && isIsoOrNull(fact[k]),
);

const isFactContract = (fact) => (
  hasProvenanceTriple(fact)
  && hasValidityKeys(fact)
  && typeof fact?.fact === "string" && fact.fact.trim().length > 0
  && typeof fact?.relation === "string" && fact.relation.trim().length > 0
);

const isCitingFactFor = (fact, entity) => (
  fact?.object === entity && matchesKeyword(fact, CITING_KEYWORDS)
);

const isOverruledFact = (fact) => (
  matchesKeyword(fact, OVERRULE_KEYWORDS) || fact?.invalid_at != null || fact?.expired_at != null
);

const relatedDirectionCounts = (facts, entity) => ({
  out: (facts ?? []).filter((f) => f?.subject === entity).length,
  in: (facts ?? []).filter((f) => f?.object === entity).length,
});

const hasBothDirections = (facts, entity) => {
  const c = relatedDirectionCounts(facts, entity);
  return c.out >= 1 && c.in >= 1;
};

const validAt = (fact, atIso) => {
  const at = Date.parse(atIso);
  if (Number.isNaN(at)) return false;
  const validMs = fact?.valid_at == null ? null : Date.parse(fact.valid_at);
  const invalidMs = fact?.invalid_at == null ? null : Date.parse(fact.invalid_at);
  if (validMs !== null && at < validMs) return false;
  if (invalidMs !== null && at >= invalidMs) return false;
  return true;
};

const allFactsValidAt = (facts, atIso) => (facts ?? []).every((f) => validAt(f, atIso));
const factKey = (f) => `${f?.relation ?? ""}|${f?.fact ?? ""}`;

const isInputInvalidError = (call) => {
  const r = call?.response;
  return call?.isError === true
    && r?.ok === false
    && r?.error?.code === "KG_INPUT_INVALID"
    && typeof r?.error?.message === "string"
    && /limit|as_of/.test(r.error.message)
    && !("facts" in (r ?? {}))
    && !("count" in (r ?? {}));
};

const isEmptyEntityResult = (call) => {
  const r = call?.response;
  return call?.isError === false
    && r?.ok === true
    && r?.count === 0
    && Array.isArray(r?.facts) && r.facts.length === 0
    && !("error" in (r ?? {}));
};

const isMissingGraphError = (result, { graph, vertical }) => {
  const sc = result?.structuredContent;
  return result?.isError === true
    && sc?.ok === false
    && sc?.error?.code === "NOT_FOUND"
    && sc.error.missing_graph === graph
    && sc.error.vertical === vertical
    && typeof sc.error.message === "string"
    && sc.error.message.includes("不存在或未建图")
    && sc.error.message.includes("kg_lane_run.py")
    && !("facts" in sc)
    && !("count" in sc);
};

const isSixKgToolsSurface = (tools) => {
  if (!tools || tools.count !== 26 || !Array.isArray(tools.names)) return false;
  if (tools.names.length !== tools.count || new Set(tools.names).size !== tools.names.length) return false;
  const kg = tools.names.filter((n) => String(n).startsWith("kg_")).sort();
  if (kg.length !== EXPECTED_KG_TOOLS.length) return false;
  return EXPECTED_KG_TOOLS.every((n, i) => kg[i] === n);
};

// ── 回执访问器 ───────────────────────────────────────────────────────────────

const loadReceipt = () => {
  const abs = resolveReceiptAbs();
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(abs, "utf8"));
  } catch (e) {
    throw new ProbeError(`读不出 ${path.relative(ROOT, abs)}（${e?.message ?? e}）— 判不出`);
  }
  must(receipt?.schema === "legal-kg-relation-query-receipt/v1", `回执 schema 异常：${receipt?.schema}`);
  return receipt;
};

const accessorFor = (receipt) => {
  const call = (id) => {
    const c = (receipt.calls ?? []).find((x) => x?.id === id);
    must(!!c, `回执缺调用 ${id}`);
    return c;
  };
  const okResponse = (id) => {
    const c = call(id);
    must(c.isError === false && c.response?.ok === true, `${id} 不是成功结果（isError=${c.isError}）`);
    must(Array.isArray(c.response?.facts), `${id} 缺 facts 数组`);
    return c.response;
  };
  const facts = (id) => okResponse(id).facts;
  return { call, okResponse, facts };
};

const domainClaims = (receipt, acc) => {
  const webEntry = (readJson("web/public/domains.json").domains ?? []).find((d) => d?.id === "data-ontology");
  const facetEntry = (readJson("facet/web/public/domains.json").domains ?? []).find((d) => d?.id === "data-ontology");
  must(!!webEntry && !!facetEntry, "两份 domains.json 均应有 data-ontology 条目");
  const relatedCount = acc.facts("related-baohanfa").length;
  const citingCount = acc.facts("citing-baohanfa").length;
  const overruledCount = acc.facts("overruled-shiShiXiZe").length;
  for (const [label, entry] of [["web/public/domains.json", webEntry], ["facet/web/public/domains.json", facetEntry]]) {
    const text = JSON.stringify(entry);
    for (const tool of ["kg_related", "kg_citing", "kg_overruled_by"]) {
      must(text.includes(tool), `${label} data-ontology 条目未声明 ${tool}`);
    }
    must(text.includes("provenance=1"), `${label} data-ontology 条目未声明 provenance=1`);
    must(text.includes(`MCP ${receipt.tools.count} 工具`), `${label} data-ontology 条目未声明 MCP ${receipt.tools.count} 工具`);
    must(text.includes(`count=${relatedCount}`), `${label} 声明与回执不一致：kg_related count=${relatedCount}`);
    must(text.includes(`count=${citingCount}`), `${label} 声明与回执不一致：kg_citing count=${citingCount}`);
    must(text.includes(`count=${overruledCount}`), `${label} 声明与回执不一致：kg_overruled_by count=${overruledCount}`);
  }
  const catalog = readJson("market-catalog.json");
  const srv = (catalog.mcpServers ?? []).find((s) => s?.name === "fd-text-core");
  must(!!srv, "market-catalog.json 缺 fd-text-core 条目");
  must(srv.configTemplate?.url === "https://mcp.finddatatech.cloud/fd-text-core/mcp",
    `market-catalog fd-text-core url 异常：${srv.configTemplate?.url}`);
  must(/^Bearer\s+/.test(srv.configTemplate?.headers?.Authorization ?? ""),
    "market-catalog fd-text-core 未声明 Bearer 鉴权头");
  return { relatedCount, citingCount, overruledCount };
};

// ── 场景 1：related / citing / overruled_by 语义 + provenance/时效契约 ────────

function checkRelq1() {
  const receipt = loadReceipt();
  const acc = accessorFor(receipt);
  must(receipt.target?.service === "fd-text-core", `回执目标服务应为 fd-text-core：${receipt.target?.service}`);
  must(receipt.target?.graph === "legal_v2", `回执图应为 legal_v2：${receipt.target?.graph}`);

  // 每条返回事实都带 provenance 三元组与时效标注（只检查成功的关系查询调用）
  const relCalls = (receipt.calls ?? []).filter(
    (c) => /^(related|citing|overruled)-/.test(c?.id ?? "") && c?.isError === false && c?.response?.ok === true,
  );
  must(relCalls.length >= 5, `成功关系查询回执不足：${relCalls.length}`);
  for (const c of relCalls) {
    for (const f of c.response.facts ?? []) {
      must(isFactContract(f), `${c.id} 的事实缺 provenance 三元组或时效标注：${JSON.stringify(f).slice(0, 200)}`);
    }
  }

  // kg_related：故意伤害罪 出边 + 入边；并含指向刑法的事实
  const guyi = acc.facts("related-guyiShanghai");
  must(guyi.length === acc.okResponse("related-guyiShanghai").count, "related-guyiShanghai count 与 facts 长度不一致");
  must(guyi.length > 0, "related-guyiShanghai 应返回事实");
  const dirs = relatedDirectionCounts(guyi, "故意伤害罪");
  must(dirs.out >= 1 && dirs.in >= 1, `kg_related 未同时覆盖出边+入边（out=${dirs.out}, in=${dirs.in}）`);
  must(hasBothDirections(guyi, "故意伤害罪"), "hasBothDirections 谓词与计数不一致");
  must(guyi.some((f) => String(f.object ?? "").includes("刑法") || String(f.subject ?? "").includes("刑法")),
    "故意伤害罪的直接关系里未见刑法相关事实");

  // 担保法 related 4 条与 domains.json 声明互证
  const baohanRelated = acc.facts("related-baohanfa");
  must(baohanRelated.length === 4, `kg_related(担保法) 期望 4 条，实际 ${baohanRelated.length}`);

  // kg_citing：只返回 target(object) 为该实体且命中引用语义的边
  const citingBaohan = acc.facts("citing-baohanfa");
  must(citingBaohan.length === 2, `kg_citing(担保法) 期望 2 条，实际 ${citingBaohan.length}`);
  for (const f of citingBaohan) {
    must(isCitingFactFor(f, "中华人民共和国担保法"),
      `kg_citing 返回了非 target=担保法或无语义命中的事实：${f.relation} / ${f.fact}`);
  }
  const citingXingfa = acc.facts("citing-xingfa");
  must(citingXingfa.length > 0, "kg_citing(中华人民共和国刑法) 应返回事实");
  for (const f of citingXingfa) {
    must(isCitingFactFor(f, "中华人民共和国刑法"),
      `kg_citing(刑法) 返回了非 target=刑法或无语义命中的事实：${f.relation} / ${f.fact}`);
  }

  // kg_overruled_by：语义命中或 invalid_at/expired_at 命中
  const overruledShishi = acc.facts("overruled-shiShiXiZe");
  must(overruledShishi.length === 1, `kg_overruled_by(实施细则) 期望 1 条，实际 ${overruledShishi.length}`);
  for (const f of overruledShishi) {
    must(isOverruledFact(f), `kg_overruled_by(实施细则) 返回了无推翻语义且无失效窗口的事实：${f.fact}`);
  }
  const overruledHunyin = acc.facts("overruled-hunyinfa");
  must(overruledHunyin.length === 2, `kg_overruled_by(婚姻法) 期望 2 条，实际 ${overruledHunyin.length}`);
  for (const f of overruledHunyin) {
    must(isOverruledFact(f), `kg_overruled_by(婚姻法) 返回了无推翻语义且无失效窗口的事实：${f.fact}`);
  }
  must(overruledHunyin.some((f) => matchesKeyword(f, OVERRULE_KEYWORDS)), "未覆盖关键词语义分支（废止/REPEALS）");
  must(overruledHunyin.some((f) => f.invalid_at != null || f.expired_at != null), "未覆盖失效窗口分支（invalid_at/expired_at）");

  // 本仓声明面互证（domains 两份 + market-catalog）
  const counts = domainClaims(receipt, acc);
  must(counts.relatedCount === 4 && counts.citingCount === 2 && counts.overruledCount === 1,
    `回执计数与声明口径不符：${JSON.stringify(counts)}`);

  // 负例自证：谓词必须能判未通
  const goodFact = guyi[0];
  must(!isFactContract({ ...goodFact, provenance: [] }), "负例自证失败：空 provenance 应判未通");
  must(!isFactContract({ ...goodFact, provenance: [{ source: "x", stable_id: "y" }] }), "负例自证失败：缺 as_of 的三元组应判未通");
  must(!isFactContract({ ...goodFact, invalid_at: "not-a-date" }), "负例自证失败：非法时效值应判未通");
  must(!hasBothDirections(guyi.filter((f) => f.subject === "故意伤害罪"), "故意伤害罪"),
    "负例自证失败：只有出边应判未通");
  must(!isCitingFactFor({ ...citingBaohan[0], object: "别的实体" }, "中华人民共和国担保法"),
    "负例自证失败：target 不是该实体应判未通");
  must(!isCitingFactFor({ relation: "RELATED", fact: "普通关联描述" }, "中华人民共和国担保法"),
    "负例自证失败：无语义命中的边应判未通");
  must(!isOverruledFact({ relation: "RELATED", fact: "普通关联描述", invalid_at: null, expired_at: null }),
    "负例自证失败：无推翻语义且无失效窗口应判未通");
  must(isOverruledFact({ relation: "RELATED", fact: "普通关联描述", invalid_at: "2021-07-28T00:00:00+00:00", expired_at: null }),
    "正例自证失败：仅凭 invalid_at 也应计入 overruled_by");

  return `related(故意伤害罪) ${guyi.length} 条出${dirs.out}/入${dirs.in}，citing(担保法) ${citingBaohan.length}、overruled(实施细则/婚姻法) ${overruledShishi.length}/${overruledHunyin.length} 条，provenance+时效契约与声明面均通过`;
}

// ── 场景 2：as_of 过滤 / 查无此实体空集 / limit<=0 校验错误 ──────────────────

function checkRelq2() {
  const receipt = loadReceipt();
  const acc = accessorFor(receipt);

  // 故意伤害罪：未过滤 9 条 → as_of 2010-01-01 只剩 2 条（未生效边被过滤）
  const guyiAll = acc.okResponse("related-guyiShanghai");
  const guyiOld = acc.okResponse("related-guyiShanghai-asof-2010");
  must(guyiAll.facts.length === 9, `related-guyiShanghai 期望 9 条，实际 ${guyiAll.facts.length}`);
  must(guyiOld.facts.length === 2, `related-guyiShanghai as_of=2010 期望 2 条，实际 ${guyiOld.facts.length}`);
  must(guyiOld.as_of === "2010-01-01T00:00:00+00:00", `as_of 回显异常：${guyiOld.as_of}`);
  must(allFactsValidAt(guyiOld.facts, "2010-01-01T00:00:00+00:00"), "as_of=2010 的返回里混入了该时点不成立的事实");
  const guyiOldKeys = new Set(guyiOld.facts.map(factKey));
  const droppedFuture = guyiAll.facts.filter((f) => !guyiOldKeys.has(factKey(f)));
  must(droppedFuture.length === 7, `as_of=2010 应过滤 7 条未生效边，实际 ${droppedFuture.length}`);
  must(droppedFuture.every((f) => !validAt(f, "2010-01-01T00:00:00+00:00")), "被过滤的事实应在该时点不成立");
  must(droppedFuture.some((f) => f.valid_at != null && Date.parse(f.valid_at) > Date.parse("2010-01-01T00:00:00+00:00")),
    "未覆盖「未生效（valid_at > as_of）」过滤分支");

  // 婚姻法：未过滤 5 条含 invalid_at 失效边；as_of 2022 过滤掉已失效边；as_of 2010 过滤掉未生效边
  const hunyinAll = acc.okResponse("related-hunyinfa");
  const hunyin2022 = acc.okResponse("related-hunyinfa-asof-2022");
  const hunyin2010 = acc.okResponse("related-hunyinfa-asof-2010");
  must(hunyinAll.facts.length === 5, `related-hunyinfa 期望 5 条，实际 ${hunyinAll.facts.length}`);
  must(hunyinAll.facts.some((f) => f.invalid_at != null), "婚姻法回执未包含带 invalid_at 的失效边");
  must(hunyin2022.facts.length === 4, `婚姻法 as_of=2022 期望 4 条，实际 ${hunyin2022.facts.length}`);
  must(allFactsValidAt(hunyin2022.facts, "2022-01-01T00:00:00+00:00"), "as_of=2022 的返回里混入了已失效边");
  const expiredFact = hunyinAll.facts.find((f) => f.invalid_at != null);
  must(!hunyin2022.facts.some((f) => factKey(f) === factKey(expiredFact)),
    "已失效边（invalid_at=2021-07-28）未被 as_of=2022 过滤");
  must(hunyin2022.facts.some((f) => String(f.relation) === "REPEALS" && validAt(f, "2022-01-01T00:00:00+00:00")),
    "as_of=2022 应保留 2021-07-28 生效的 REPEALS 事实");
  must(hunyin2010.facts.length === 1, `婚姻法 as_of=2010 期望 1 条，实际 ${hunyin2010.facts.length}`);
  must(allFactsValidAt(hunyin2010.facts, "2010-01-01T00:00:00+00:00"), "as_of=2010 的返回里混入了该时点不成立的事实");
  must(hunyin2010.facts.some((f) => String(f.relation) === "EFFECTIVE"),
    "as_of=2010 应保留 2001-2021 有效的 EFFECTIVE 事实");

  // 查无此实体：空列表、不报错
  const unknown = acc.call("related-unknown-entity");
  must(isEmptyEntityResult(unknown), `查无此实体应返回 ok 空列表：${JSON.stringify(unknown).slice(0, 220)}`);

  // limit<=0：三件关系工具都返回 KG_INPUT_INVALID，且不返回 facts/count
  for (const id of ["limit-zero-related", "limit-zero-citing", "limit-zero-overruled"]) {
    const c = acc.call(id);
    must(isInputInvalidError(c), `${id} 应返回 KG_INPUT_INVALID 校验错误：${JSON.stringify(c).slice(0, 220)}`);
  }
  // 非法 as_of：relationship 工具回 KG_INPUT_INVALID
  for (const id of ["invalid-asof-related", "invalid-asof-citing"]) {
    const c = acc.call(id);
    must(isInputInvalidError(c), `${id} 应返回 KG_INPUT_INVALID：${JSON.stringify(c).slice(0, 220)}`);
  }

  // 负例自证
  const mixed = [...guyiOld.facts, droppedFuture[0]];
  must(!allFactsValidAt(mixed, "2010-01-01T00:00:00+00:00"), "负例自证失败：混入未生效边应判未通");
  must(!allFactsValidAt([...hunyin2022.facts, expiredFact], "2022-01-01T00:00:00+00:00"),
    "负例自证失败：混入已失效边应判未通");
  must(!isInputInvalidError({ isError: false, response: { ok: true, facts: [], count: 0 } }),
    "负例自证失败：空集冒充成功应判未通");
  must(!isInputInvalidError({ isError: true, response: { ok: false, error: { code: "KG_INPUT_INVALID", message: "limit" }, facts: [], count: 0 } }),
    "负例自证失败：错误载荷混入 facts/count 应判未通");
  must(!isEmptyEntityResult({ isError: true, response: { ok: false, error: { code: "NOT_FOUND" } } }),
    "负例自证失败：查无此实体报错应判未通");

  return `as_of 过滤：故意伤害罪 9→2（未生效 7 条剔除）、婚姻法 5→4（失效边剔除）/5→1（未生效剔除）；查无此实体空列表；limit<=0 与非法 as_of 均 KG_INPUT_INVALID`;
}

// ── 场景 3：tools/list 六件 KG 工具 + 图缺失 NOT_FOUND/missing_graph + 校验错误

function checkRelq3() {
  const receipt = loadReceipt();
  const acc = accessorFor(receipt);

  must(isSixKgToolsSurface(receipt.tools), `tools/list 不是 26 件且 KG 族恰为 6 件：count=${receipt.tools?.count}, kg=${(receipt.tools?.names ?? []).filter((n) => String(n).startsWith("kg_")).join(",")}`);
  const desc = receipt.tools.kgToolDescriptions ?? {};
  must(/出边\+入边/.test(desc.kg_related ?? "") && /as_of/.test(desc.kg_related ?? ""),
    `kg_related 工具描述缺出边+入边/as_of 口径：${desc.kg_related}`);
  must(/被引对象/.test(desc.kg_citing ?? "") && /引用语义/.test(desc.kg_citing ?? ""),
    `kg_citing 工具描述缺被引对象/引用语义口径：${desc.kg_citing}`);
  must(/推翻|废止|取代/.test(desc.kg_overruled_by ?? "") && /invalid_at\/expired_at/.test(desc.kg_overruled_by ?? ""),
    `kg_overruled_by 工具描述缺推翻语义/失效窗口口径：${desc.kg_overruled_by}`);

  // 图缺失：NOT_FOUND + missing_graph + vertical，不混入 facts/count 冒充空结果
  const mg = receipt.missingGraphContract;
  must(!!mg && !mg.error, `missingGraphContract 回执异常：${JSON.stringify(mg).slice(0, 200)}`);
  must(isMissingGraphError(mg.result, { graph: "gov_v3", vertical: "gov" }),
    `图缺失契约不符：${JSON.stringify(mg.result).slice(0, 300)}`);
  must(isMissingGraphError(mg.registered_legal_control?.result, { graph: "legal_v2", vertical: "legal" }),
    "legal 垂域的图缺失契约不符（应按垂域路由到 legal_v2）");

  // 不存在的垂域图：NOT_FOUND，且不返回空集冒充无事实
  const unknownVertical = acc.call("unknown-vertical");
  must(unknownVertical.isError === true
    && unknownVertical.response?.ok === false
    && unknownVertical.response?.error?.code === "NOT_FOUND"
    && !("facts" in (unknownVertical.response ?? {}))
    && !("count" in (unknownVertical.response ?? {})),
  `未知垂域应返回 NOT_FOUND 且无 facts/count：${JSON.stringify(unknownVertical).slice(0, 260)}`);
  must(/未注册 KG 垂域/.test(unknownVertical.response?.error?.message ?? "")
    && /legal/.test(unknownVertical.response?.error?.message ?? "")
    && /gov/.test(unknownVertical.response?.error?.message ?? ""),
  `未知垂域错误未列出可选垂域：${unknownVertical.response?.error?.message}`);

  // limit<=0 / 非法 as_of 均为 KG_INPUT_INVALID，不返回空集冒充无事实
  for (const id of [
    "limit-zero-related", "limit-zero-citing", "limit-zero-overruled",
    "invalid-asof-related", "invalid-asof-citing",
  ]) {
    const c = acc.call(id);
    must(isInputInvalidError(c), `${id} 应返回 KG_INPUT_INVALID：${JSON.stringify(c).slice(0, 220)}`);
  }

  // 本仓声明面：两份 domains.json 声明 MCP 26 工具 + 三件关系工具（与回执互证）
  const accr = accessorFor(receipt);
  const counts = domainClaims(receipt, accr);
  must(counts.relatedCount === 4 && counts.citingCount === 2 && counts.overruledCount === 1,
    `counts 与声明不一致：${JSON.stringify(counts)}`);

  // 负例自证
  must(!isSixKgToolsSurface({ ...receipt.tools, names: receipt.tools.names.filter((n) => n !== "kg_overruled_by") }),
    "负例自证失败：缺 kg_overruled_by 应判未通");
  must(!isSixKgToolsSurface({ ...receipt.tools, count: 23 }),
    "负例自证失败：工具数不是 26 应判未通");
  const mutatedMg = { isError: true, structuredContent: { ok: false, error: { code: "NOT_FOUND", vertical: "gov", message: "不存在或未建图 kg_lane_run.py" } } };
  must(!isMissingGraphError(mutatedMg, { graph: "gov_v3", vertical: "gov" }),
    "负例自证失败：缺 missing_graph 应判未通");
  const masquerade = { isError: false, structuredContent: { ok: true, facts: [], count: 0 } };
  must(!isMissingGraphError(masquerade, { graph: "gov_v3", vertical: "gov" }),
    "负例自证失败：空集冒充图缺失应判未通");

  return `tools/list 26 件且 KG 族 6 件（${EXPECTED_KG_TOOLS.join(" / ")}）；图缺失 NOT_FOUND+missing_graph(gov_v3/legal_v2)；未知垂域 NOT_FOUND；limit<=0/非法 as_of 均 KG_INPUT_INVALID`;
}

const CHECKS = {
  "acc-ont-relq-1": checkRelq1,
  "acc-ont-relq-2": checkRelq2,
  "acc-ont-relq-3": checkRelq3,
};

if (all) {
  let failures = 0;
  for (const [scenarioId, fn] of Object.entries(CHECKS)) {
    try {
      const msg = fn();
      console.log(`pass ${STORY}.${scenarioId}: ${msg}`);
    } catch (e) {
      failures += 1;
      console.error(`FAIL ${STORY}.${scenarioId}: ${e?.message ?? e}`);
    }
  }
  if (failures > 0) console.error(`${failures} scenario(s) failed`);
  process.exit(failures > 0 ? 1 : 0);
}

if (story !== STORY) {
  console.error(`unknown story ${story}（期望 ${STORY}）`);
  process.exit(2);
}
const fn = CHECKS[scenario];
if (!fn) {
  console.error(`unknown scenario ${scenario}（有：${Object.keys(CHECKS).join(", ")}）`);
  process.exit(2);
}
try {
  const msg = fn(scenario);
  console.log(`pass ${STORY}.${scenario}: ${msg}`);
  process.exit(0);
} catch (e) {
  console.error(`FAIL ${STORY}.${scenario}: ${e?.message ?? e}`);
  process.exit(1);
}