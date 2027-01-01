// expose-catalog — 跨机对外入口的目录（machine / service / grant 三对象 + 审计）。
//
// 存储是单文件 JSON（原子写：tmp + rename），对象很小、写频率低（只有控制面
// 变更写；数据面每次请求只读）。目录只回答「有什么、属于谁、健不健康」，不做
// 鉴权裁决——裁决在 expose-authorize.js，边缘每次请求现读现判、不缓存。
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const EXPOSE_MODES = Object.freeze(["private", "granted", "public-anonymous"]);
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
/** ability 逻辑名（ability-endpoints/1 的键），如 fd-memory / library。 */
export const ABILITY_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RESERVED_SLUGS = new Set(["www", "api", "admin", "localhost", "apps"]);
const SERVICE_TTL_MIN_SEC = 60;
const SERVICE_TTL_MAX_SEC = 7 * 24 * 3600;
const GRANT_TTL_MIN_SEC = 30;
const GRANT_TTL_MAX_SEC = 7 * 24 * 3600;

export function sha256Hex(s) {
  return crypto.createHash("sha256").update(String(s)).digest("hex");
}

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

/** 上游规范成 `host:port`（只允许 HTTP 回源地址，不带路径/凭据）。 */
export function normalizeUpstream(input) {
  const raw = String(input ?? "").trim();
  if (!raw) return { ok: false, error: "upstream 不能为空（形如 127.0.0.1:8790）" };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let u;
  try {
    u = new URL(withScheme);
  } catch {
    return { ok: false, error: `upstream 不是合法地址：${raw}` };
  }
  if (u.protocol !== "http:") return { ok: false, error: "upstream 只支持 http://（边缘终止外部请求，回源走本机明文 HTTP）" };
  if (!u.hostname) return { ok: false, error: "upstream 必须显式带端口，如 127.0.0.1:8790" };
  // URL 会把 http 默认端口 80 归一成空串——显式写了 :80 与没写端口要区分开。
  const rawPort = u.port || (/^(?:http:\/\/)?[^/]*:80(?:\/|$)/.test(raw) ? "80" : "");
  if (!rawPort) return { ok: false, error: "upstream 必须显式带端口，如 127.0.0.1:8790" };
  if (u.username || u.password) return { ok: false, error: "upstream 不允许带凭据" };
  if ((u.pathname && u.pathname !== "/") || u.search || u.hash) return { ok: false, error: "upstream 只写 host:port，不允许路径/查询串" };
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: "upstream 端口非法" };
  const host = u.hostname.includes(":") && !u.hostname.startsWith("[") ? `[${u.hostname}]` : u.hostname;
  return { ok: true, upstream: `${host}:${port}` };
}

/** 归一允许的路径前缀（host+端口+路径前缀三重匹配里的第三重）。 */
export function normalizePathPrefixes(input) {
  let list;
  if (input == null || input === "") list = [];
  else if (Array.isArray(input)) list = input;
  else list = String(input).split(",");
  const out = [];
  for (const raw of list) {
    let p = String(raw ?? "").trim();
    if (!p) continue;
    if (!p.startsWith("/")) return { ok: false, error: `路径前缀必须以 / 开头：${p}` };
    if (p.includes("..") || /[\s?#]/.test(p)) return { ok: false, error: `路径前缀含非法字符：${p}` };
    if (p.length > 1) p = p.replace(/\/+$/, "");
    if (!out.includes(p)) out.push(p);
  }
  return { ok: true, prefixes: out };
}

export function normalizeServiceTtl(ttlSec) {
  if (ttlSec == null || ttlSec === "" || ttlSec === 0) return { ok: true, ttlSec: null };
  const n = Number(ttlSec);
  if (!Number.isInteger(n) || n < SERVICE_TTL_MIN_SEC || n > SERVICE_TTL_MAX_SEC) {
    return { ok: false, error: `TTL 秒数需为 ${SERVICE_TTL_MIN_SEC}–${SERVICE_TTL_MAX_SEC} 的整数（0 表示不自动过期）` };
  }
  return { ok: true, ttlSec: n };
}

/** 归一服务上的 ability 逻辑名：空/none → null（不是能力端点），否则小写后校验。 */
export function normalizeAbilityName(input) {
  if (input == null) return { ok: true, ability: null };
  const raw = String(input).trim().toLowerCase();
  if (!raw || raw === "none" || raw === "null") return { ok: true, ability: null };
  if (!ABILITY_NAME_RE.test(raw)) {
    return { ok: false, error: `ability 逻辑名需为 1–64 位小写字母/数字/点/下划线/连字符（如 fd-memory），收到：${raw}` };
  }
  return { ok: true, ability: raw };
}

export function validateSlug(slug) {
  const s = String(slug ?? "").trim().toLowerCase();
  if (!SLUG_RE.test(s)) return { ok: false, error: "slug 需为 1–40 位小写字母/数字/连字符，且不能以连字符开头或结尾" };
  if (RESERVED_SLUGS.has(s)) return { ok: false, error: `slug ${s} 是保留名` };
  return { ok: true, slug: s };
}

function emptyCatalog() {
  return { schema: "facet-expose-catalog/1", machines: [], services: [], grants: [] };
}

export function createExposeCatalog({ file, now = () => Date.now(), fsImpl = fs } = {}) {
  if (!file) throw new Error("expose catalog 需要 file 路径");
  const dir = path.dirname(file);
  const auditFile = path.join(dir, "audit.jsonl");

  function read() {
    let text;
    try {
      text = fsImpl.readFileSync(file, "utf8");
    } catch (e) {
      if (e?.code === "ENOENT") return emptyCatalog();
      throw e;
    }
    const data = JSON.parse(text);
    return {
      schema: data.schema || "facet-expose-catalog/1",
      machines: Array.isArray(data.machines) ? data.machines : [],
      services: Array.isArray(data.services) ? data.services : [],
      grants: Array.isArray(data.grants) ? data.grants : [],
    };
  }
  function write(data) {
    fsImpl.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fsImpl.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fsImpl.renameSync(tmp, file);
  }
  function mutate(fn) {
    const data = read();
    const result = fn(data);
    write(data);
    return result;
  }

  // ── machines ──
  function registerMachine({ name, account, agentVersion = null } = {}) {
    const nm = String(name ?? "").trim();
    if (!nm || nm.length > 64) return { ok: false, error: "机器名需为 1–64 个字符" };
    const acct = String(account ?? "").trim().toLowerCase();
    if (!acct) return { ok: false, error: "缺少归属账号" };
    const nodeKey = `exn_${crypto.randomBytes(24).toString("base64url")}`;
    const machine = {
      id: newId("m"),
      account: acct,
      name: nm,
      agentVersion,
      nodeKeyHash: sha256Hex(nodeKey),
      createdAt: now(),
      lastSeenAt: null,
      health: { status: "never-connected" },
    };
    mutate((data) => {
      data.machines.push(machine);
    });
    return { ok: true, machine: publicMachine(machine), nodeKey };
  }

  function publicMachine(m) {
    if (!m) return null;
    const { nodeKeyHash: _hash, ...rest } = m;
    return { ...rest };
  }

  function verifyNodeCredential(machineId, token) {
    const m = getMachine(machineId);
    if (!m || !token) return false;
    const a = Buffer.from(m.nodeKeyHash, "hex");
    const b = Buffer.from(sha256Hex(token), "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function getMachine(id) {
    return read().machines.find((m) => m.id === id) || null;
  }
  function listMachines(account) {
    const acct = account ? String(account).toLowerCase() : null;
    return read()
      .machines.filter((m) => !acct || m.account === acct)
      .map(publicMachine);
  }
  function heartbeatMachine(id, patch = {}) {
    return mutate((data) => {
      const m = data.machines.find((x) => x.id === id);
      if (!m) return null;
      m.lastSeenAt = now();
      if (patch.agentVersion) m.agentVersion = String(patch.agentVersion).slice(0, 64);
      if (patch.health && typeof patch.health === "object") m.health = patch.health;
      return publicMachine(m);
    });
  }
  function removeMachine(id) {
    return mutate((data) => {
      const idx = data.machines.findIndex((m) => m.id === id);
      if (idx < 0) return false;
      data.machines.splice(idx, 1);
      data.services = data.services.filter((s) => s.machineId !== id);
      return true;
    });
  }

  // 令牌轮换：生成新的一次性节点密钥（只返回一次，盘上只存 hash），旧密钥下一次 /agent
  // 握手或机器凭据调用即失效（边缘侧同时踢掉旧连接，见 expose-edge.disconnectMachine）。
  function rotateNodeKey(id, { account } = {}) {
    const acct = account ? String(account).trim().toLowerCase() : null;
    return mutate((data) => {
      const m = data.machines.find((x) => x.id === id);
      if (!m) return { ok: false, error: "机器不存在", status: 404 };
      if (acct && m.account !== acct) return { ok: false, error: "机器不属于当前账号", status: 403 };
      const nodeKey = `exn_${crypto.randomBytes(24).toString("base64url")}`;
      m.nodeKeyHash = sha256Hex(nodeKey);
      m.keyRotatedAt = now();
      m.updatedAt = m.keyRotatedAt;
      return { ok: true, machine: publicMachine(m), nodeKey };
    });
  }

  // ── services ──
  function validateServiceFields(data, fields, { selfId = null, account = null } = {}) {
    const out = {};
    if (fields.name !== undefined) {
      const nm = String(fields.name ?? "").trim();
      if (!nm || nm.length > 80) return { ok: false, error: "服务名需为 1–80 个字符" };
      out.name = nm;
    }
    if (fields.slug !== undefined) {
      const sv = validateSlug(fields.slug);
      if (!sv.ok) return sv;
      if (data.services.some((s) => s.id !== selfId && s.slug === sv.slug)) return { ok: false, error: `slug ${sv.slug} 已被占用` };
      out.slug = sv.slug;
    }
    if (fields.upstream !== undefined) {
      const uv = normalizeUpstream(fields.upstream);
      if (!uv.ok) return uv;
      out.upstream = uv.upstream;
    }
    if (fields.mode !== undefined) {
      const mode = String(fields.mode ?? "").trim();
      if (!EXPOSE_MODES.includes(mode)) return { ok: false, error: `mode 只能是 ${EXPOSE_MODES.join(" / ")}` };
      out.mode = mode;
    }
    if (fields.pathPrefixes !== undefined) {
      const pv = normalizePathPrefixes(fields.pathPrefixes);
      if (!pv.ok) return pv;
      out.pathPrefixes = pv.prefixes;
    }
    if (fields.ability !== undefined) {
      const av = normalizeAbilityName(fields.ability);
      if (!av.ok) return av;
      const acct = account ? String(account).toLowerCase() : null;
      if (av.ability && data.services.some((s) => s.id !== selfId && s.ability === av.ability && (!acct || s.account === acct))) {
        return { ok: false, error: `ability ${av.ability} 已被本账号的另一个服务占用` };
      }
      out.ability = av.ability;
    }
    if (fields.enabled !== undefined) out.enabled = Boolean(fields.enabled);
    if (fields.ttlSec !== undefined) {
      const tv = normalizeServiceTtl(fields.ttlSec);
      if (!tv.ok) return tv;
      out.ttlSec = tv.ttlSec;
      out.expiresAt = tv.ttlSec == null ? null : now() + tv.ttlSec * 1000;
    }
    return { ok: true, fields: out };
  }

  function createService({ machineId, account, name, slug, upstream, mode, pathPrefixes, ttlSec, ability } = {}) {
    const acct = String(account ?? "").trim().toLowerCase();
    return mutate((data) => {
      const machine = data.machines.find((m) => m.id === machineId);
      if (!machine) return { ok: false, error: "机器不存在" };
      if (machine.account !== acct) return { ok: false, error: "这台机器不属于当前账号" };
      const v = validateServiceFields(data, { name, slug, upstream, mode, pathPrefixes, ttlSec, ability, enabled: true }, { account: acct });
      if (!v.ok) return v;
      const f = v.fields;
      if (f.mode === "public-anonymous" && (!f.pathPrefixes || f.pathPrefixes.length === 0)) {
        return { ok: false, error: "public-anonymous 必须显式登记 pathPrefixes（匿名模式不允许整站开放）" };
      }
      const service = {
        id: newId("svc"),
        machineId,
        account: acct,
        name: f.name,
        slug: f.slug,
        upstream: f.upstream,
        mode: f.mode,
        pathPrefixes: f.pathPrefixes || [],
        ability: f.ability ?? null,
        enabled: true,
        ttlSec: f.ttlSec ?? null,
        expiresAt: f.expiresAt ?? null,
        createdAt: now(),
      };
      data.services.push(service);
      return { ok: true, service };
    });
  }

  function updateService(id, patch = {}, { account } = {}) {
    return mutate((data) => {
      const svc = data.services.find((s) => s.id === id);
      if (!svc) return { ok: false, error: "服务不存在" };
      if (account && svc.account !== String(account).toLowerCase()) return { ok: false, error: "服务不属于当前账号" };
      const v = validateServiceFields(data, patch, { selfId: id, account: svc.account });
      if (!v.ok) return v;
      const f = v.fields;
      const nextMode = f.mode ?? svc.mode;
      const nextPrefixes = f.pathPrefixes ?? svc.pathPrefixes;
      if (nextMode === "public-anonymous" && (!nextPrefixes || nextPrefixes.length === 0)) {
        return { ok: false, error: "public-anonymous 必须显式登记 pathPrefixes（匿名模式不允许整站开放）" };
      }
      Object.assign(svc, f);
      if (f.ttlSec !== undefined || f.mode !== undefined || f.slug !== undefined || f.ability !== undefined) svc.updatedAt = now();
      return { ok: true, service: svc };
    });
  }

  function removeService(id, { account } = {}) {
    return mutate((data) => {
      const idx = data.services.findIndex((s) => s.id === id);
      if (idx < 0) return false;
      if (account && data.services[idx].account !== String(account).toLowerCase()) return false;
      data.services.splice(idx, 1);
      return true;
    });
  }
  function getService(id) {
    return read().services.find((s) => s.id === id) || null;
  }
  function findServiceBySlug(slug) {
    const s = String(slug ?? "").toLowerCase();
    return read().services.find((x) => x.slug === s) || null;
  }
  function listServices(account) {
    const acct = account ? String(account).toLowerCase() : null;
    return read().services.filter((s) => !acct || s.account === acct);
  }

  // ── grants ──
  function createGrantRecord({ serviceId, sub, scopes, ttlSec = 600, issuedBy } = {}) {
    return mutate((data) => {
      const svc = data.services.find((s) => s.id === serviceId);
      if (!svc) return { ok: false, error: "服务不存在" };
      const subject = String(sub ?? "").trim();
      if (!subject) return { ok: false, error: "缺少被授权主体 sub" };
      const n = Number(ttlSec);
      if (!Number.isInteger(n) || n < GRANT_TTL_MIN_SEC || n > GRANT_TTL_MAX_SEC) {
        return { ok: false, error: `grant TTL 秒数需为 ${GRANT_TTL_MIN_SEC}–${GRANT_TTL_MAX_SEC} 的整数` };
      }
      const pv = normalizePathPrefixes(scopes);
      if (!pv.ok) return pv;
      const scopesOut = pv.prefixes.length ? pv.prefixes : ["/"];
      const nowMs = now();
      const record = {
        id: newId("gr"),
        serviceId,
        serviceSlug: svc.slug,
        sub: subject,
        scope: scopesOut,
        issuedBy: String(issuedBy ?? "").toLowerCase() || null,
        createdAt: nowMs,
        expiresAt: nowMs + n * 1000,
        revokedAt: null,
      };
      data.grants.push(record);
      return { ok: true, grant: record };
    });
  }
  function listGrants({ serviceId, account } = {}) {
    let servicesFilter = null;
    if (account) {
      const acct = String(account).toLowerCase();
      servicesFilter = new Set(read().services.filter((s) => s.account === acct).map((s) => s.id));
    }
    return read().grants.filter((g) => (!serviceId || g.serviceId === serviceId) && (!servicesFilter || servicesFilter.has(g.serviceId)));
  }
  function getGrant(id) {
    return read().grants.find((g) => g.id === id) || null;
  }
  function revokeGrant(id) {
    return mutate((data) => {
      const g = data.grants.find((x) => x.id === id);
      if (!g) return null;
      if (!g.revokedAt) g.revokedAt = now();
      return g;
    });
  }

  // ── audit（append-only jsonl；只追加不改）──
  function appendAudit(entry) {
    try {
      fsImpl.mkdirSync(dir, { recursive: true });
      fsImpl.appendFileSync(auditFile, `${JSON.stringify({ ts: now(), ...entry })}\n`);
    } catch {
      /* 审计写失败不阻断数据面，但错误由调用方日志兜底 */
    }
  }
  function listAudit({ limit = 50, serviceId } = {}) {
    let lines;
    try {
      lines = fsImpl.readFileSync(auditFile, "utf8").split("\n").filter(Boolean);
    } catch (e) {
      if (e?.code === "ENOENT") return [];
      throw e;
    }
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      try {
        const rec = JSON.parse(lines[i]);
        if (serviceId && rec.serviceId !== serviceId) continue;
        out.push(rec);
      } catch {
        /* 坏行跳过 */
      }
    }
    return out.reverse();
  }

  return {
    file,
    auditFile,
    registerMachine,
    verifyNodeCredential,
    getMachine,
    listMachines,
    heartbeatMachine,
    removeMachine,
    rotateNodeKey,
    createService,
    updateService,
    removeService,
    getService,
    findServiceBySlug,
    listServices,
    createGrantRecord,
    listGrants,
    getGrant,
    revokeGrant,
    appendAudit,
    listAudit,
  };
}
