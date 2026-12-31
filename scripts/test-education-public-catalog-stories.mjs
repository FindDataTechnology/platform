#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all；无参被单元分片收集不算失败
// education 公开目录故事场景判据（openspec: education-public-catalog-evidence）。
// 仅覆盖 us-edu-public-catalog-live 的 2 条场景：acc-edu-pub-1 / acc-edu-pub-2。
//
// 证据源（本仓在册的 2026-12-29 真实回执，不伪造重跑）：
//   - openspec/changes/education-public-catalog-evidence/receipts/public-catalog-2026-12-29.json
//     * 公网 https://qicai.finddatatech.cloud/api/mcp 匿名 POST initialize（Accept 带
//       application/json + text/event-stream）→ 200 + Mcp-Session-Id（32 hex）+ via 1.1 Caddy；
//     * Caddy /api/mcp* → /public/mcp 轮询 5 台 Ready 节点 31909（5 台直探均 400=健康）；
//     * 同会话 tools/list 只见 3 只读工具；匿名 tools/call edu_overview 返回 status=ok
//       与按许可层分组的 published_by_license_layer（122+230+134+2182 = 2668 = fd_edu 库计数）；
//       edu_search / edu_item_detail 匿名真调均返回带 license_layer 的真实条目；
//     * 目录数据面恢复前的 2026-12-25 20:48 CST 观测（3.23s channel_failure/timeout/catalog-store）
//       与恢复后的带日期匿名回执均在册；fd-industry-data 目录测试 34 passed。
//   - 判据在 JS 里独立复算：产物 sha256 互锁、许可层分组求和、通道计数、库计数与回执三方对账。
//
// 能力缺失 / 字段漂移 / 契约不在时具名报红（exit 1），不做 TODO 桩。
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load as loadYaml } from "js-yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-education-public-catalog-stories.mjs --story us-edu-public-catalog-live --scenario acc-edu-pub-1 | --all");
  process.exit(0);
}

const STORY = "us-edu-public-catalog-live";
const CHANGE = "education-public-catalog-evidence";
// 归档后 change 目录会带日期前缀迁入 archive/；活跃区优先、归档目录兜底（同 career/ecommerce 故事判据）。
const CHANGE_DIR = (() => {
  const active = `openspec/changes/${CHANGE}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const hit = readdirSync(path.join(ROOT, "openspec/changes/archive"))
      .filter((n) => n.endsWith(`-${CHANGE}`))
      .sort()
      .pop();
    if (hit) return `openspec/changes/archive/${hit}`;
  } catch {}
  return active;
})();
const RECEIPT_REL = `${CHANGE_DIR}/receipts/public-catalog-2026-12-29.json`;
const RECEIPT_DATE = "2026-12-29";
const EXPECTED_LAYERS = { oa_cc_by: 122, cc0_pd: 230, metadata_only: 134, "cc-by-nc": 2182 };
const EXPECTED_TOOLS = ["edu_search", "edu_item_detail", "edu_overview"];
const EXPECTED_UPSTREAMS = [
  "100.64.0.9:31909", "100.64.0.11:31909", "100.64.0.13:31909",
  "100.64.0.15:31909", "100.64.0.16:31909",
];

const readText = (p) => readFileSync(path.join(ROOT, p), "utf8");
const loadJson = (p) => JSON.parse(readText(p));
const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const sha256File = (p) => sha256Hex(readFileSync(path.join(ROOT, p)));
const fail = (msg) => { throw new Error(msg); };
const assert = (cond, msg) => { if (!cond) fail(msg); };
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const canon = (o) => JSON.stringify(Object.fromEntries(
  Object.entries(o ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
const sameMap = (a, b) => canon(a) === canon(b);
const isHex = (s, n) => new RegExp(`^[0-9a-f]{${n}}$`).test(String(s ?? ""));
function expectFail(label, fn) {
  let threw = false;
  try { fn(); } catch { threw = true; }
  assert(threw, `负例未报红：${label}`);
}

function loadReceipt() {
  let r;
  try {
    r = loadJson(RECEIPT_REL);
  } catch (err) {
    fail(`读不出回执 ${RECEIPT_REL}：${err?.message ?? err}`);
  }
  assert(r && typeof r === "object", "回执不是对象");
  assert(r.schema === "education-public-catalog-receipt/v1", `回执 schema=${r.schema}`);
  assert(r.story === STORY, `回执 story=${r.story}（应 ${STORY}）`);
  assert(r.date === RECEIPT_DATE, `回执 date=${r.date}（应 ${RECEIPT_DATE}）`);
  assert(typeof r.recorded_at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?[+-]\d{2}:\d{2}$/.test(r.recorded_at),
    `回执 recorded_at 非 ISO+时区：${r.recorded_at}`);
  assert(r.recorded_at.startsWith(RECEIPT_DATE), `recorded_at=${r.recorded_at} 与日期 ${RECEIPT_DATE} 不一致`);
  assert(Array.isArray(r.scenarios) && r.scenarios.includes("acc-edu-pub-1") && r.scenarios.includes("acc-edu-pub-2"),
    `回执 scenarios 未覆盖两条场景：${JSON.stringify(r.scenarios)}`);
  assert(r.subject?.repo === "fd-industry-data", `subject.repo=${r.subject?.repo}`);
  assert(isHex(r.subject?.commit, 40), `subject.commit=${r.subject?.commit}`);
  assert(r.subject?.commit === "d067ac4cbeb04bd342bc8cc268fe91e1c1a40681",
    `subject.commit 不是在册的 2026-12-26 基線：${r.subject?.commit}`);
  assert(typeof r.subject?.commit_date === "string" && r.subject.commit_date.length > 0, "回执缺 commit_date");
  for (const f of [
    "edu_catalog/server.py", "edu_catalog/tools.py", "edu_catalog/pg_store.py",
    "edu_catalog/schema.sql", "edu_catalog/tool-surface.json",
    "scripts/education_rebuild_load.py", "tests/test_edu_public_read_tier.py",
    "tests/test_edu_catalog_surface.py",
  ]) {
    assert(isHex(r.subject?.file_hashes?.[f], 64), `回执缺 ${f} 的 sha256 指纹`);
  }
  assert(isHex(r.probe?.sha256, 64), "回执缺 probe.sha256");
  const probeActual = sha256File(r.probe.script);
  assert(probeActual === r.probe.sha256, `探针脚本 ${r.probe.script} sha256 漂移：${probeActual}`);
  return r;
}

function artifactPath(rel) {
  return rel.startsWith("openspec/") ? rel : `${CHANGE_DIR}/${rel}`;
}

function loadArtifacts(r) {
  const artifacts = r.artifacts ?? {};
  for (const key of ["raw", "pytest"]) {
    const a = artifacts[key];
    assert(a && typeof a.path === "string", `回执缺 artifacts.${key}`);
    const actual = sha256File(artifactPath(a.path));
    assert(actual === a.sha256, `${a.path} sha256=${actual}（回执记 ${a.sha256}）`);
  }
  const raw = loadJson(artifactPath(artifacts.raw.path));
  const pytest = readText(artifactPath(artifacts.pytest.path));
  return { raw, pytest, artifacts };
}

function checkPytest(r, pytest) {
  assert(/34 passed/.test(pytest), `pytest 产物未见 34 passed：${pytest.slice(-200)}`);
  const m = pytest.match(/(\d+ passed(?: in [\d.]+s)?)/);
  assert(m, "pytest 产物未找到 summary 行");
  assert(typeof r.artifacts.pytest.summary === "string" && r.artifacts.pytest.summary.includes(m[1]),
    `回执 pytest summary=${r.artifacts.pytest.summary} 与产物 ${m[1]} 不一致`);
}

function checkRawShape(raw) {
  assert(raw?.schema === "education-public-catalog-raw/v1", `raw.schema=${raw?.schema}`);
  assert(raw.public?.endpoint === "https://qicai.finddatatech.cloud/api/mcp", `raw endpoint=${raw.public?.endpoint}`);
  assert(raw.public?.accept_header === "application/json, text/event-stream", "raw accept_header 缺双 Accept");
  assert(raw.public?.initialize?.http_status === 200, `raw initialize=${raw.public?.initialize?.http_status}`);
  assert(raw.public?.tools_list?.http_status === 200, `raw tools/list=${raw.public?.tools_list?.http_status}`);
  for (const k of ["edu_overview", "edu_search", "edu_item_detail"]) {
    assert(raw.public?.[k]?.http_status === 200, `raw ${k} http=${raw.public?.[k]?.http_status}`);
    assert(raw.public?.[k]?.isError === false, `raw ${k} isError=${raw.public?.[k]?.isError}`);
    assert(sameJson(raw.public?.[k]?.structuredContent, raw.public?.[k]?.envelope),
      `raw ${k} structuredContent 与 content text 信封不一致`);
  }
}

function checkPub1(r, raw) {
  const p1 = r.acc_edu_pub_1 ?? {};
  const init = raw.public.initialize;
  assert(p1.endpoint === "https://qicai.finddatatech.cloud/api/mcp", `endpoint=${p1.endpoint}`);
  assert(p1.accept_header === "application/json, text/event-stream", "accept_header 未同时带 json 与 sse");
  assert(p1.http_status === 200, `initialize HTTP=${p1.http_status}（应 200）`);
  assert(init.http_status === 200, `raw initialize HTTP=${init.http_status}`);
  assert(typeof p1.elapsed_ms === "number" && p1.elapsed_ms > 0 && p1.elapsed_ms < 5000,
    `initialize elapsed_ms=${p1.elapsed_ms} 非法`);
  assert(p1.elapsed_ms === init.elapsed_ms, `回执 elapsed_ms=${p1.elapsed_ms} 与 raw=${init.elapsed_ms} 不一致`);
  assert(p1.mcp_session_id?.present === true, "Mcp-Session-Id 缺失");
  assert(p1.mcp_session_id?.length === 32 && p1.mcp_session_id?.hex === true,
    `Mcp-Session-Id 形态非法：${JSON.stringify(p1.mcp_session_id)}`);
  assert(isHex(p1.mcp_session_id?.sha256, 64), "Mcp-Session-Id sha256 缺失");
  assert(p1.mcp_session_id.sha256 === init.headers["mcp-session-id-sha256"], "Mcp-Session-Id sha256 与 raw 不一致");
  assert(init.headers["mcp-session-id-present"] === true && init.headers["mcp-session-id-len"] === 32,
    "raw initialize 缺 32 hex 会话 id");
  assert(String(p1.content_type).includes("text/event-stream"), `content-type=${p1.content_type}`);
  assert(String(p1.via).includes("Caddy"), `Via=${p1.via}（应经边缘 Caddy）`);
  assert(p1.server_info?.name === "edu-catalog", `serverInfo.name=${p1.server_info?.name}`);
  assert(init.response?.serverInfo?.name === "edu-catalog", "raw initialize serverInfo 不是 edu-catalog");
  assert(p1.protocol_version === "2025-03-26", `protocolVersion=${p1.protocol_version}`);

  // Caddy → /public/mcp + 5 台 Ready 节点 31909
  const caddy = p1.caddy ?? {};
  assert(caddy.config_path === "/etc/caddy/Caddyfile", `caddy.config_path=${caddy.config_path}`);
  assert(caddy.rewrite?.from === "/api/mcp" && caddy.rewrite?.to === "/public/mcp",
    `caddy rewrite=${JSON.stringify(caddy.rewrite)}`);
  assert(sameJson(caddy.upstreams, EXPECTED_UPSTREAMS),
    `caddy upstreams=${JSON.stringify(caddy.upstreams)}（应 5 台 ${EXPECTED_UPSTREAMS.join(",")}）`);
  const block = raw.context?.edge?.route_block ?? "";
  assert(block.includes("handle /api/mcp*"), "Caddy 配置块缺 handle /api/mcp*");
  assert(block.includes("rewrite * /public/mcp"), "Caddy 配置块缺 rewrite * /public/mcp");
  for (const u of EXPECTED_UPSTREAMS) {
    assert(block.includes(u), `Caddy 配置块缺上游 ${u}`);
  }
  assert(caddy.all_upstreams_ready_nodes === true, "5 台上游未全部映射 Ready 节点");
  const nodes = raw.context?.cluster?.nodes ?? [];
  for (const u of EXPECTED_UPSTREAMS) {
    const ip = u.split(":")[0];
    const n = nodes.find((x) => x.internal_ip === ip);
    assert(n && n.ready === true, `上游 ${u} 对应节点非 Ready`);
  }
  assert(Array.isArray(caddy.upstream_probes) && caddy.upstream_probes.length === 5,
    "缺 5 台上游直探记录");
  for (const probe of caddy.upstream_probes) {
    assert(EXPECTED_UPSTREAMS.includes(probe.upstream), `未知上游探针 ${probe.upstream}`);
    assert(probe.http_status === 400, `上游 ${probe.upstream} 直探 HTTP=${probe.http_status}（应 400=健康路由）`);
  }
  const dep = p1.cluster?.deployment ?? {};
  assert(dep.namespace === "fd-prod" && dep.name === "edu-catalog", "deployment 非 fd-prod/edu-catalog");
  assert(dep.service_node_port === 31909 && dep.container_port === 8411,
    `NodePort/端口=${dep.service_node_port}/${dep.container_port}`);
  assert(dep.ready_replicas >= 1, `edu-catalog ready_replicas=${dep.ready_replicas}`);
  assert(String(dep.image).includes("edu-catalog:sha-b26aec0"), `镜像=${dep.image}`);
  assert(raw.context.deployment.service_node_port === 31909, "raw deployment NodePort 非 31909");

  const stab = p1.initialize_stability ?? {};
  assert(stab.runs >= 4 && Array.isArray(stab.http_statuses) && stab.http_statuses.length === stab.runs,
    `initialize_stability=${JSON.stringify(stab)}`);
  assert(stab.http_statuses.every((s) => s === 200), `initialize_stability 状态=${stab.http_statuses}`);
  assert(stab.all_session_id_present === true, "initialize_stability 有缺 Mcp-Session-Id");
}

function checkPub2(r, raw) {
  const p2 = r.acc_edu_pub_2 ?? {};
  const tools = raw.public.tools_list.tools.map((t) => t.name).sort();
  assert(sameJson(tools, [...EXPECTED_TOOLS].sort()),
    `公开面 tools/list=${JSON.stringify(tools)}（应仅 3 只读工具）`);
  assert(sameJson([...(p2.tools_listed ?? [])].sort(), [...EXPECTED_TOOLS].sort()),
    `回执 tools_listed=${JSON.stringify(p2.tools_listed)}`);
  assert(p2.public_read_only_tools_only === true, "公开面出现非只读工具");
  assert(p2.same_session === true, "edu_overview 未记同一会话");

  // edu_overview：按许可层分组 + 库计数三方对账
  const ov = raw.public.edu_overview.envelope;
  const o = p2.edu_overview ?? {};
  assert(o.http_status === 200 && o.is_error === false, `overview http/isError=${o.http_status}/${o.is_error}`);
  assert(o.status === "ok", `edu_overview status=${o.status}（应 ok）`);
  assert(ov.status === "ok", `raw edu_overview status=${ov.status}`);
  assert(o.channel_failure === false, "回执仍标 channel_failure");
  assert(!("reason" in ov) && !("channel" in ov), "edu_overview 返回故障信封字段");
  assert(sameMap(o.published_by_license_layer, EXPECTED_LAYERS),
    `published_by_license_layer=${JSON.stringify(o.published_by_license_layer)}`);
  assert(sameMap(ov.published_by_license_layer, EXPECTED_LAYERS),
    `raw published_by_license_layer=${JSON.stringify(ov.published_by_license_layer)}`);
  const layerSum = Object.values(ov.published_by_license_layer).reduce((a, b) => a + b, 0);
  const chanSum = Object.values(ov.by_channel ?? {}).reduce((a, b) => a + b.count, 0);
  assert(layerSum === 2668, `许可层分组求和=${layerSum}（应 2668）`);
  assert(o.license_layer_total === layerSum, `回执 license_layer_total=${o.license_layer_total}（应 ${layerSum}）`);
  assert(chanSum === layerSum, `by_channel 求和=${chanSum} 与许可层=${layerSum} 不一致`);
  assert(o.by_channel_total === chanSum, `回执 by_channel_total=${o.by_channel_total}`);
  assert(ov.catalog?.total_ingested === 2668, `catalog.total_ingested=${ov.catalog?.total_ingested}`);
  assert(ov.catalog?.unpublished_excluded === 0 && ov.catalog?.withdrawn_or_merged_excluded === 0,
    `catalog 排除计数=${JSON.stringify(ov.catalog)}`);
  assert(o.db_total_catalog_items === 2668 && o.db_total_catalog_items === ov.catalog.total_ingested,
    `db_total_catalog_items=${o.db_total_catalog_items}`);
  const dbBySource = raw.context?.database?.by_source ?? {};
  const chanFromOverview = Object.fromEntries(Object.entries(ov.by_channel).map(([k, v]) => [k, v.count]));
  assert(sameMap(dbBySource, chanFromOverview),
    `库 by_source=${JSON.stringify(dbBySource)} 与 overview by_channel=${JSON.stringify(chanFromOverview)} 不一致`);
  assert(sameMap(o.db_by_source, dbBySource), "回执 db_by_source 与 raw 库计数不一致");
  assert(o.db_by_source_matches_by_channel === true, "回执 db_by_source_matches_by_channel 非 true");
  const dbLayers = raw.context?.database?.published_by_license_layer ?? {};
  assert(sameMap(dbLayers, EXPECTED_LAYERS), `库 published_by_license_layer=${JSON.stringify(dbLayers)}`);
  assert(sameJson(o.db_license_layer_matches, true), "回执 db_license_layer_matches 非 true");
  assert(typeof ov.as_of === "string" && ov.as_of.length > 0, "overview 缺 as_of");

  // edu_search：真实条目 + 许可层 + 来源 + 新鲜度
  const s = raw.public.edu_search.envelope;
  const rs = p2.edu_search ?? {};
  assert(rs.http_status === 200 && rs.is_error === false && rs.status === "ok",
    `edu_search http/isError/status=${rs.http_status}/${rs.is_error}/${rs.status}`);
  assert(s.status === "ok" && Array.isArray(s.items) && s.items.length >= 2,
    `raw edu_search items=${s.items?.length}`);
  assert(rs.item_count === s.items.length, `回执 search item_count=${rs.item_count} 与 raw=${s.items.length} 不一致`);
  for (const it of s.items) {
    assert(Boolean(it.license_layer), `edu_search 条目 ${it.resource_id} 缺 license_layer`);
    assert(Boolean(it.as_of) && Boolean(it.source_url), `edu_search 条目 ${it.resource_id} 缺 as_of/source_url`);
    assert(Boolean(it.license), `edu_search 条目 ${it.resource_id} 缺 license`);
  }
  assert(rs.all_items_have_license_layer === true && rs.all_items_have_as_of_source_url === true,
    "回执 search 许可层/溯源标志非 true");
  assert(sameJson(rs.first_item, Object.fromEntries(
    ["resource_id", "title", "resource_type", "license", "license_layer", "commercial_ok", "body_state", "as_of", "source_url"]
      .map((k) => [k, s.items[0][k]]))), "回执 search.first_item 与 raw 不一致");
  assert(rs.first_item?.resource_id === "edu.book.wikibooks.en.5899", `search 首条 id=${rs.first_item?.resource_id}`);
  assert(rs.first_item?.license_layer === "oa_cc_by" && rs.first_item?.commercial_ok === true,
    `search 首条许可层=${rs.first_item?.license_layer}/${rs.first_item?.commercial_ok}`);

  // edu_item_detail：同一 id 详情带许可层 + 卡片边界
  const d = raw.public.edu_item_detail.envelope;
  const rd = p2.edu_item_detail ?? {};
  assert(rd.http_status === 200 && rd.is_error === false && rd.status === "ok",
    `edu_item_detail http/isError/status=${rd.http_status}/${rd.is_error}/${rd.status}`);
  assert(d.status === "ok" && d.item?.resource_id === rs.first_item.resource_id,
    `detail item=${d.item?.resource_id} 与 search 首条不一致`);
  assert(rd.resource_id === d.item.resource_id, `回执 detail id=${rd.resource_id}`);
  assert(rd.license_layer === d.item.license_layer && rd.license_layer === "oa_cc_by",
    `detail license_layer=${rd.license_layer}`);
  assert(rd.commercial_ok === true && rd.body_state === "link_only",
    `detail commercial_ok/body_state=${rd.commercial_ok}/${rd.body_state}`);
  assert(String(d.item.card_boundary?.note ?? "").startsWith("正文在原站"),
    `detail card_boundary=${JSON.stringify(d.item.card_boundary)}`);
  assert(rd.card_boundary?.note === d.item.card_boundary.note, "回执 detail card_boundary 与 raw 不一致");
  assert(Boolean(rd.source_url) && rd.source_url === d.item.source_url, "detail source_url 不一致");
  assert(Boolean(rd.as_of) && rd.as_of === d.item.as_of, "detail as_of 不一致");

  // qicai 首页右栏：真 MCP 响应 + 调 edu_overview（打包 hoisted JS）
  const h = p2.homepage ?? {};
  const rh = raw.public.homepage;
  assert(rh.http_status === 200 && rh.script_http_status === 200, `首页/脚本 HTTP=${rh.http_status}/${rh.script_http_status}`);
  for (const flag of ["has_mcp_endpoint", "has_edu_search_call", "has_edu_overview_call", "mentions_edu_item_detail", "mentions_license_layer"]) {
    assert(rh[flag] === true, `首页探针 ${flag} 非 true`);
    assert(h[flag] === true, `回执首页 ${flag} 非 true`);
  }
  assert(h.endpoint === "https://qicai.finddatatech.cloud/api/mcp", `首页 endpoint=${h.endpoint}`);
  assert(h.source_repo === "fd-qicai-web" && h.source_file === "src/pages/index.astro",
    `首页源=${h.source_repo}/${h.source_file}`);
  assert(isHex(h.source_commit, 40) && isHex(h.source_sha256, 64), "首页源提交/文件指纹缺失");
  assert(String(h.source_anchors?.endpoint ?? "").includes(":21"), "首页 endpoint 行号缺 :21");
  assert(String(h.source_anchors?.edu_overview_call ?? "").includes("src/pages/index.astro:"),
    "首页 edu_overview 调用行号缺失");
  assert(String(h.given_anchor_drift ?? "").includes("漂移"), "首页 Given 行号漂移未登记");

  // 数据面恢复前失败与故障信封口径
  const pf = p2.prior_failure ?? {};
  assert(pf.status === "channel_failure" && pf.reason === "timeout" && pf.channel === "catalog-store",
    `prior_failure=${JSON.stringify(pf)}`);
  assert(pf.elapsed_s === 3.23 && pf.measured_at === "2026-12-25T20:48:00+08:00",
    `prior_failure 时间/耗时=${pf.measured_at}/${pf.elapsed_s}`);
  const fe = p2.failure_envelope_evidence ?? {};
  assert(fe.connect_timeout_s === 3 && fe.channel === "catalog-store",
    `failure_envelope=${JSON.stringify(fe)}`);
  assert(Array.isArray(fe.reasons) && fe.reasons.includes("timeout") && fe.reasons.includes("upstream_unreachable"),
    "failure_envelope reasons 缺 timeout/upstream_unreachable");
  assert(fe.now_recovered === true, "failure_envelope.now_recovered 非 true");
  assert(String(fe.catalog_tests).includes("34 passed"), `catalog_tests=${fe.catalog_tests}`);
}

// 5 条诚实边界（4.1 缺 2 通道与示例 no_match / 4.2 单副本单 Pod 进程内会话 /
// 4.3 蓝图 Given 行号漂移 / 4.4 偶发 502 未定位 / 4.5 故事保持 draft）：
// 把「未做」固化成判据，口径或边界被改写即具名报红。
function checkHonestBoundaries(r, raw) {
  const lim = r.limitations;
  assert(Array.isArray(lim) && lim.length === 5,
    `limitations 条数=${Array.isArray(lim) ? lim.length : typeof lim}（应 5 条：缺通道 / 单副本 / Given 漂移 / 偶发 502 / 范围与 draft）`);
  const findLim = (needle, label) => {
    const hit = lim.find((s) => typeof s === "string" && s.includes(needle));
    assert(hit, `limitations 缺 ${label}（找不到「${needle}」）`);
    return hit;
  };

  // 4.1 重建目录缺 gutenberg_catalog / podcast_rss 两通道，示例查询真 no_match
  const chanLim = findLim("gutenberg_catalog", "4.1 缺通道边界");
  assert(chanLim.includes("podcast_rss") && chanLim.includes("7 个来源通道") && chanLim.includes("2668 条"),
    `4.1 limitations 通道口径漂移：${chanLim}`);
  assert(chanLim.includes("Democracy and Education") && chanLim.includes("no_match")
    && chanLim.includes("未实时确认") && chanLim.includes("未在生产库补灌缺失通道"),
  `4.1 limitations 缺示例查询/未补灌口径：${chanLim}`);
  const ov = raw.public.edu_overview.envelope;
  const channels = Object.keys(ov.by_channel ?? {});
  assert(channels.length === 7, `4.1 by_channel 通道数=${channels.length}（应 7）`);
  assert(!channels.includes("gutenberg_catalog") && !channels.includes("podcast_rss"),
    `4.1 by_channel 出现本应缺失的通道：${JSON.stringify(channels)}`);
  const sqRaw = raw.public.homepage_sample_query ?? {};
  assert(sqRaw.query === "Democracy and Education" && sqRaw.status === "no_match" && sqRaw.item_count === 0,
    `4.1 raw 示例查询口径=${JSON.stringify(sqRaw)}`);
  const sq = r.acc_edu_pub_2?.homepage_sample_query ?? {};
  assert(sq.query === "Democracy and Education" && sq.status === "no_match" && sq.item_count === 0,
    `4.1 回执示例查询口径=${JSON.stringify(sq)}`);
  assert(String(sq.honest_note ?? "").includes("no_match") && String(sq.honest_note ?? "").includes("podcast_rss")
    && String(sq.honest_note ?? "").includes("7 通道"),
  `4.1 回执示例查询 honest_note 漂移：${sq.honest_note}`);

  // 4.2 edu-catalog 单副本单 Pod，会话在进程内不跨 Pod 共享
  const podLim = findLim("单副本单 Pod", "4.2 单副本单 Pod 边界");
  assert(podLim.includes("fd-prod/edu-catalog 1/1") && podLim.includes("会话存于进程内")
    && podLim.includes("不支持跨 Pod 会话共享"),
  `4.2 limitations 口径漂移：${podLim}`);
  const dep = r.acc_edu_pub_1?.cluster?.deployment ?? {};
  assert(dep.replicas === 1 && dep.ready_replicas === 1, `4.2 replicas=${dep.replicas}/${dep.ready_replicas}（应 1/1）`);
  const pod = dep.pod ?? {};
  assert(typeof pod.name === "string" && pod.name.startsWith("edu-catalog-") && pod.phase === "Running",
    `4.2 pod=${JSON.stringify(pod)}`);
  assert(raw.context?.deployment?.replicas === 1 && raw.context?.deployment?.ready_replicas === 1,
    `4.2 raw deployment replicas=${raw.context?.deployment?.replicas}/${raw.context?.deployment?.ready_replicas}`);

  // 4.3 蓝图 Given 行号快照漂移：旧快照登记在册且蓝图正文未改
  const driftLim = findLim(":21/:59/:316", "4.3 蓝图 Given 行号漂移边界");
  assert(driftLim.includes(":21/:60/:341/:356") && driftLim.includes("9d53eb3") && driftLim.includes("本包不改蓝图验收正文"),
    `4.3 limitations 口径漂移：${driftLim}`);
  const home = r.acc_edu_pub_2?.homepage ?? {};
  const anchors = home.source_anchors ?? {};
  assert(anchors.endpoint === "src/pages/index.astro:21" && anchors.record_panel === "src/pages/index.astro:60"
    && anchors.edu_search_call === "src/pages/index.astro:341" && anchors.edu_overview_call === "src/pages/index.astro:356",
  `4.3 首页源锚点=${JSON.stringify(anchors)}`);
  assert(String(home.given_anchor_drift ?? "").includes(":21、:59、:316"), `4.3 given_anchor_drift=${home.given_anchor_drift}`);
  const rawHomeSrc = raw.context?.homepage_source ?? {};
  assert(sameJson(rawHomeSrc.anchors, anchors), `4.3 raw 首页锚点=${JSON.stringify(rawHomeSrc.anchors)} 与回执不一致`);
  assert(String(rawHomeSrc.blueprint_given_anchors ?? "").includes(":21、:59、:316"),
    `4.3 raw blueprint_given_anchors=${rawHomeSrc.blueprint_given_anchors}`);

  // 4.4 2026-12-28 02:12 CST 单次偶发 502 未定位根因，本次稳定性复测不含 502
  const riskLim = findLim("2026-12-28 02:12 CST", "4.4 偶发 502 残留风险边界");
  assert(riskLim.includes("502") && riskLim.includes("未复现") && riskLim.includes("未定位到具体上游")
    && riskLim.includes("连续 10 次") && riskLim.includes("5 次稳定复测均 200"),
  `4.4 limitations 口径漂移：${riskLim}`);
  const stab = r.acc_edu_pub_1?.initialize_stability ?? {};
  assert(Array.isArray(stab.http_statuses) && stab.http_statuses.length >= 4
    && stab.http_statuses.every((s) => s === 200) && stab.http_statuses.filter((s) => s === 502).length === 0,
  `4.4 本次稳定性复测掺 502：${JSON.stringify(stab.http_statuses)}`);

  // 4.5 故事保持 draft，不改 fd-industry-data / fd-qicai-web 实现或生产目录数据
  const scopeLim = findLim("不改 fd-industry-data", "4.5 范围与故事 draft 边界");
  assert(scopeLim.includes("不改生产目录数据") && scopeLim.includes("故事 status 保持 draft")
    && scopeLim.includes("不标 verified"),
  `4.5 limitations 口径漂移：${scopeLim}`);
}

function loadBlueprint() {
  return loadYaml(readText("product-blueprints/education.yaml"));
}

function checkBlueprintStory(bp) {
  const s = (bp?.user_stories ?? []).find((x) => x.id === STORY);
  assert(s, `蓝图缺故事 ${STORY}`);
  assert(s.status === "draft", `故事 status=${s.status}（必须保持 draft，不标 verified）`);
  assert((s.links?.changes ?? []).includes(CHANGE), `蓝图 ${STORY}.links.changes 未挂 ${CHANGE}`);
  const accIds = (s.acceptance ?? []).map((a) => a.id);
  assert(accIds.includes("acc-edu-pub-1") && accIds.includes("acc-edu-pub-2"),
    `蓝图验收场景=${JSON.stringify(accIds)}`);
  const hero = (s.acceptance ?? []).find((a) => a.id === "acc-edu-pub-2") ?? {};
  assert(String(hero.given ?? "").includes("src/pages/index.astro:21、:59、:316"),
    `蓝图 acc-edu-pub-2 Given 行号快照被改（应保留旧快照 :21、:59、:316）：${hero.given}`);
  const hist = (bp.history ?? []).find((h) => Number(h.version) >= 7 && String(h.note ?? "").includes(CHANGE));
  assert(hist, "蓝图缺 version>=7 history 登记");
  assert(Number(bp.version) >= 7, `蓝图 version=${bp.version}（应 >=7）`);
  return s;
}

function repoAnchors() {
  const bp = loadBlueprint();
  checkBlueprintStory(bp);

  const prop = readText(`${CHANGE_DIR}/proposal.md`);
  assert(/^---[\s\S]*?stories:\s*\n\s*-\s*us-edu-public-catalog-live[\s\S]*?---/.test(prop),
    "proposal.md frontmatter 未声明 us-edu-public-catalog-live");
  const osp = readText(`${CHANGE_DIR}/.openspec.yaml`);
  assert(/schema:\s*spec-driven/.test(osp), ".openspec.yaml 缺 schema: spec-driven");

  const decl = loadYaml(readText(`${CHANGE_DIR}/acceptance.yaml`));
  const list = decl?.scenarios ?? [];
  assert(list.length === 2, `acceptance.yaml scenarios=${list.length}（应 2）`);
  for (const sc of ["acc-edu-pub-1", "acc-edu-pub-2"]) {
    const item = list.find((x) => x.story === STORY && x.scenario === sc);
    assert(item, `acceptance.yaml 缺 ${STORY}.${sc}`);
    assert(item.kind === "command-succeeds", `${sc} kind=${item.kind}`);
    assert(String(item.target).includes(`--story ${STORY} --scenario ${sc}`), `${sc} target=${item.target}`);
  }
}

const CHECKS = {
  [`${STORY}.acc-edu-pub-1`]: () => {
    const r = loadReceipt();
    const { raw, pytest } = loadArtifacts(r);
    checkRawShape(raw);
    checkPytest(r, pytest);
    checkPub1(r, raw);
    checkHonestBoundaries(r, raw);
    repoAnchors();

    // 负例自证：initialize 502 / 缺会话头 / 上游少于 5 台 / 非 Caddy / 稳定性失败
    const badStatus = structuredClone(r);
    badStatus.acc_edu_pub_1.http_status = 502;
    expectFail("initialize 502 仍判通过", () => checkPub1(badStatus, raw));
    const noSession = structuredClone(r);
    noSession.acc_edu_pub_1.mcp_session_id.present = false;
    expectFail("缺 Mcp-Session-Id 仍判通过", () => checkPub1(noSession, raw));
    const badUp = structuredClone(r);
    badUp.acc_edu_pub_1.caddy.upstreams = badUp.acc_edu_pub_1.caddy.upstreams.slice(0, 4);
    expectFail("Caddy 上游少于 5 台仍判通过", () => checkPub1(badUp, raw));
    const badVia = structuredClone(r);
    badVia.acc_edu_pub_1.via = "direct";
    expectFail("未经 Caddy 仍判通过", () => checkPub1(badVia, raw));
    const badStab = structuredClone(r);
    badStab.acc_edu_pub_1.initialize_stability.http_statuses = [200, 502, 200, 200];
    expectFail("initialize 稳定性掺 502 仍判通过", () => checkPub1(badStab, raw));

    // 诚实边界负例自证：缺通道被补灌 / 示例查询变有结果 / 单副本变多副本 / 删 502 风险
    const filledCh = structuredClone(raw);
    filledCh.public.edu_overview.envelope.by_channel.gutenberg_catalog = { count: 1 };
    expectFail("by_channel 出现 gutenberg_catalog 仍判通过", () => checkHonestBoundaries(r, filledCh));
    const fakeHit = structuredClone(r);
    fakeHit.acc_edu_pub_2.homepage_sample_query.status = "ok";
    expectFail("示例查询由 no_match 改成 ok 仍判通过", () => checkHonestBoundaries(fakeHit, raw));
    const multiPod = structuredClone(r);
    multiPod.acc_edu_pub_1.cluster.deployment.ready_replicas = 2;
    expectFail("单副本单 Pod 口径改成 2 副本仍判通过", () => checkHonestBoundaries(multiPod, raw));
    const lost502 = structuredClone(r);
    lost502.limitations = lost502.limitations.map((s) => (String(s).includes("2026-12-28 02:12 CST") ? "无残留风险" : s));
    expectFail("删掉偶发 502 残留风险登记仍判通过", () => checkHonestBoundaries(lost502, raw));

    return `匿名 initialize 200（${r.acc_edu_pub_1.elapsed_ms}ms，via ${r.acc_edu_pub_1.via}）+ 32 hex Mcp-Session-Id；` +
      `Caddy /api/mcp→/public/mcp 轮询 5 台 Ready 节点 31909（5/5 直探 400 健康）；` +
      `4 次稳定性复测全 200 带会话；诚实边界 5 条判据锁定（缺 2 通道 / 单副本单 Pod / Given 漂移 / 偶发 502 / 故事 draft）；负例自证`;
  },

  [`${STORY}.acc-edu-pub-2`]: () => {
    const r = loadReceipt();
    const { raw, pytest } = loadArtifacts(r);
    checkRawShape(raw);
    checkPytest(r, pytest);
    checkPub2(r, raw);
    checkHonestBoundaries(r, raw);
    repoAnchors();

    // 负例自证：故障信封 / 许可层计数篡改 / 工具缺失 / 详情缺许可层 / 首页不调 edu_overview / raw 篡改
    const chFail = structuredClone(r);
    chFail.acc_edu_pub_2.edu_overview.status = "channel_failure";
    expectFail("edu_overview channel_failure 仍判通过", () => checkPub2(chFail, raw));
    const badLayer = structuredClone(r);
    badLayer.acc_edu_pub_2.edu_overview.published_by_license_layer["cc-by-nc"] = 2181;
    expectFail("许可层计数被篡改仍判通过", () => checkPub2(badLayer, raw));
    const badSum = structuredClone(r);
    badSum.acc_edu_pub_2.edu_overview.license_layer_total = 2667;
    expectFail("许可层求和与库计数不一致仍判通过", () => checkPub2(badSum, raw));
    const noTool = structuredClone(r);
    noTool.acc_edu_pub_2.tools_listed = ["edu_search", "edu_overview"];
    expectFail("3 只读工具缺一仍判通过", () => checkPub2(noTool, raw));
    const badSearch = structuredClone(r);
    badSearch.acc_edu_pub_2.edu_search.first_item.license_layer = null;
    expectFail("edu_search 条目缺许可层仍判通过", () => checkPub2(badSearch, raw));
    const badDetail = structuredClone(r);
    badDetail.acc_edu_pub_2.edu_item_detail.status = "no_match";
    expectFail("edu_item_detail 无详情仍判通过", () => checkPub2(badDetail, raw));
    const badHome = structuredClone(r);
    badHome.acc_edu_pub_2.homepage.has_edu_overview_call = false;
    expectFail("首页不调 edu_overview 仍判通过", () => checkPub2(badHome, raw));
    const badRaw = structuredClone(raw);
    badRaw.public.edu_overview.envelope.published_by_license_layer["cc-by-nc"] = 1;
    expectFail("raw 产物许可层被篡改仍判通过", () => checkPub2(r, badRaw));
    const badHash = structuredClone(r);
    badHash.artifacts.raw.sha256 = "0".repeat(64);
    expectFail("产物指纹不符仍判通过", () => loadArtifacts(badHash));

    // 诚实边界负例自证：删 limitation / 锚点退回旧快照 / 范围声明被改 / 故事被标 verified
    const missingLim = structuredClone(r);
    missingLim.limitations.pop();
    expectFail("删掉一条诚实边界 limitation 仍判通过", () => checkHonestBoundaries(missingLim, raw));
    const lostDrift = structuredClone(r);
    lostDrift.acc_edu_pub_2.homepage.source_anchors.edu_overview_call = "src/pages/index.astro:316";
    expectFail("首页锚点退回旧快照 :316 仍判通过", () => checkHonestBoundaries(lostDrift, raw));
    const fakeScope = structuredClone(r);
    fakeScope.limitations = fakeScope.limitations.map((s) => (String(s).includes("不改 fd-industry-data") ? "故事已 verified" : s));
    expectFail("范围与故事 draft 边界被改仍判通过", () => checkHonestBoundaries(fakeScope, raw));
    const verifiedBp = loadBlueprint();
    verifiedBp.user_stories.find((s) => s.id === STORY).status = "verified";
    expectFail("故事被标成 verified 仍判通过", () => checkBlueprintStory(verifiedBp));

    return `3 只读工具匿名真调（tools/list 仅 edu_search/edu_item_detail/edu_overview）；` +
      `edu_overview ok（${r.acc_edu_pub_2.edu_overview.elapsed_ms}ms）许可层 ${JSON.stringify(EXPECTED_LAYERS)} 合计 2668 = fd_edu 库计数；` +
      `edu_search(calculus) 2 条带许可层/来源/as_of；edu_item_detail ${r.acc_edu_pub_2.edu_item_detail.resource_id} oa_cc_by + 卡片边界；` +
      `首页 200 且 hoisted JS 调 edu_search/edu_overview；恢复前 2026-12-25 20:48 channel_failure 在册；` +
      `诚实边界 5 条判据锁定（缺 2 通道 + 示例 no_match / 单副本单 Pod / Given 漂移 / 偶发 502 / 故事 draft）；负例自证`;
  },
};

function runOne(storyId, scenarioId) {
  const key = `${storyId}.${scenarioId}`;
  const fn = CHECKS[key];
  if (!fn) fail(`未知场景 ${key}（有：${Object.keys(CHECKS).join(", ")}）`);
  return fn();
}

if (all) {
  let failed = 0;
  for (const key of Object.keys(CHECKS)) {
    const [s, sc] = key.split(".");
    try {
      const detail = runOne(s, sc);
      console.log(`PASS ${key} — ${detail}`);
    } catch (err) {
      failed += 1;
      console.error(`FAIL ${key} — ${err?.message ?? err}`);
    }
  }
  process.exit(failed > 0 ? 1 : 0);
}

try {
  const detail = runOne(story, scenario);
  console.log(`PASS ${story}.${scenario} — ${detail}`);
} catch (err) {
  console.error(`FAIL ${story}.${scenario} — ${err?.message ?? err}`);
  process.exit(1);
}