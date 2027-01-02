// ── 数据集目录：同一份声明，本机和云端给出同一套"看得见"的目录 ──────────────────
//
// 云端能力托管的承诺是"能力上客户感不到差异"：本机 agent 看到的目录、能调的视图、
// 拿到的列名，和云端应当一模一样。差别只允许出现在**能不能执行**上——
// 本地给不了的重件（大库、设备农场）标 `blocked` 并给出确定的码，让 agent 转去调云端，
// 而不是让它看到一个"这里没有这个能力"的假世界（那会让本地/云端两套逻辑分叉）。
//
// 所以这里只有纯函数，不碰数据库、不读环境以外的状态：
//   · describeDatasets()   —— 目录面（谁可见、谁 blocked、为什么）
//   · resolveDatasetQuery() —— 执行前的裁决（数据集/视图存在性 + hostProfile + 参数）
//   · assertReadOnlySql()  —— 服务端资产的最后一道门（只允许单条 SELECT/WITH）
//
// 数据集声明字段（datasets.json 或内置）：
//   kind         "sqlite" | "postgres"
//   file         sqlite 的文件路径（postgres 不需要）
//   dsnEnv       postgres 的 DSN 环境变量名（DSN 不写进声明文件，声明文件会进仓库）
//   hostProfile  "any" | "local" | "cloud"   —— 缺省 any；cloud 的条目在本机标 blocked
//   auth         "none" | "cloud-ability"    —— 声明这组数据面要不要登录态（目录里可见）
//   title        人读的标题
//   views        { 名字: { sql, params, columns } }
//                sqlite 用 `?` 占位，postgres 用 `$1..$n`；params 的声音由声明决定，
//                调用方永远不能传 SQL。

const HOST_PROFILES = ["any", "local", "cloud"];

/** 当前机器的画像。云端执行体显式声明 FACET_HOST_PROFILE=cloud，其余一律按本机算。 */
export function hostProfileOf(env = process.env) {
  const raw = String(env?.FACET_HOST_PROFILE ?? "").trim().toLowerCase();
  return raw === "cloud" ? "cloud" : "local";
}

function profileMatches(required, current) {
  if (!required || required === "any") return true;
  return required === current;
}

const SAFE_SQL = /^(select|with)\b/i;
const FORBIDDEN = /\b(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|copy|call|do|vacuum|reindex|refresh|listen|notify|set|reset)\b/i;

/**
 * 服务端声明的 SQL 也只允许只读：声明文件是可写的资产，写错一行不该变成写库事故。
 * 返回 null 表示放行，否则返回拒绝原因。
 */
export function assertReadOnlySql(sql) {
  const text = String(sql ?? "").trim();
  if (!text) return "SQL 为空";
  if (!SAFE_SQL.test(text)) return "只允许 SELECT / WITH 开头";
  // 去掉字符串字面量与注释再判关键字，避免把 `'delete me'` 这种数据误判成写操作
  const skeleton = text
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''");
  if (skeleton.includes(";") && skeleton.trim().replace(/;\s*$/, "").includes(";")) {
    return "不允许多条语句";
  }
  const bad = skeleton.match(FORBIDDEN);
  if (bad) return `不允许出现 ${bad[1].toUpperCase()}`;
  return null;
}

function normalizeView(name, raw) {
  const sql = String(raw?.sql ?? "").trim();
  return {
    name,
    sql,
    params: Array.isArray(raw?.params) ? raw.params.map(String) : [],
    columns: Array.isArray(raw?.columns) ? raw.columns.map(String) : [],
    maxRows: Number.isFinite(Number(raw?.maxRows)) ? Number(raw.maxRows) : null,
    title: raw?.title ? String(raw.title) : null,
  };
}

/** 把声明规整成目录条目（带 status），坏条目直接剔掉并记账，不静默半残。 */
export function describeDatasets(datasets, { hostProfile = "local" } = {}) {
  const entries = [];
  const invalid = [];
  for (const [id, raw] of Object.entries(datasets ?? {})) {
    if (!raw || typeof raw !== "object") {
      invalid.push({ id, reason: "声明不是对象" });
      continue;
    }
    const kind = String(raw.kind ?? "sqlite").toLowerCase();
    if (kind !== "sqlite" && kind !== "postgres") {
      invalid.push({ id, reason: `不认识的 kind: ${kind}` });
      continue;
    }
    const required = String(raw.hostProfile ?? "any").toLowerCase();
    if (!HOST_PROFILES.includes(required)) {
      invalid.push({ id, reason: `不认识的 hostProfile: ${required}` });
      continue;
    }
    const views = Object.entries(raw.views ?? {}).map(([name, v]) => normalizeView(name, v));
    if (views.length === 0) {
      invalid.push({ id, reason: "没有任何视图" });
      continue;
    }
    const blocked = !profileMatches(required, hostProfile);
    entries.push({
      id,
      title: raw.title ? String(raw.title) : null,
      kind,
      hostProfile: required,
      auth: String(raw.auth ?? "none").toLowerCase(),
      status: blocked ? "blocked" : "available",
      reason: blocked ? "dataset_requires_cloud" : null,
      views: views.map(({ name, params, columns, maxRows }) => ({ name, params, columns, maxRows })),
    });
  }
  return { entries, invalid };
}

/**
 * 执行前裁决：先认数据集，再认视图，再看这台机器配不配执行。
 * 顺序很重要——本机对 cloud-only 数据集返回的一定是 `dataset_requires_cloud`
 * （告诉她"去调云端"，而不是"没有这个东西"）。
 */
export function resolveDatasetQuery({ datasets, hostProfile = "local", datasetId, viewName }) {
  const wantId = String(datasetId ?? "").trim();
  const wantView = String(viewName ?? "").trim();
  const raw = datasets?.[wantId];
  if (!raw || typeof raw !== "object") {
    return {
      ok: false,
      code: "dataset_not_found",
      message: `没有这个数据集：${wantId || "(空)"}；可用：${Object.keys(datasets ?? {}).join(", ") || "(无)"}`,
    };
  }
  const required = String(raw.hostProfile ?? "any").toLowerCase();
  if (!profileMatches(required, hostProfile)) {
    return {
      ok: false,
      code: "dataset_requires_cloud",
      message: `数据集 ${wantId} 只在云端执行（hostProfile=${required}）；本机请通过云端能力调用，不要在此执行`,
    };
  }
  const viewRaw = raw.views?.[wantView];
  if (!viewRaw) {
    return {
      ok: false,
      code: "dataset_view_not_found",
      message: `数据集 ${wantId} 没有视图 ${wantView || "(空)"}；可用：${Object.keys(raw.views ?? {}).join(", ") || "(无)"}`,
    };
  }
  const bad = assertReadOnlySql(viewRaw.sql);
  if (bad) {
    return { ok: false, code: "dataset_declaration_invalid", message: `视图 ${wantId}.${wantView} 的 SQL 不合规：${bad}` };
  }
  return {
    ok: true,
    dataset: { id: wantId, kind: String(raw.kind ?? "sqlite").toLowerCase(), dsnEnv: raw.dsnEnv ? String(raw.dsnEnv) : null, file: raw.file ? String(raw.file) : null, statementTimeoutMs: raw.statementTimeoutMs ?? null },
    view: normalizeView(wantView, viewRaw),
  };
}

/** 把声明里的参数名换成实际绑定值；缺省即"不过滤"（声明方约定的可选参数）。 */
export function bindViewParams(view, { limit, params = {} } = {}) {
  return (view.params ?? []).map((name) => {
    if (name === "limit") return limit;
    if (Object.prototype.hasOwnProperty.call(params, name)) return params[name];
    return null;
  });
}
