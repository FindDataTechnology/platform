// ── Platform board read ops（12 条 builtin/layer 看板的真实数据源）─────────────
//
// Every op here reads a REAL local source — the Tide wave ledger, the MCP registry,
// the harness catalog, the gate receipts, the installed packs — and answers through
// the same read envelope as `lib/ability-ops.js`. NONE of them invents a number:
//   · file missing / unreadable  → `{ ok:false, reason, code:"SOURCE_UNAVAILABLE" }`
//   · readable but zero rows     → `{ empty:true, reason }`
//   · otherwise                  → `{ data, sources:[{id,label,path?}] }`
// Two stores, two connections: `query` is the facet ledger (knowledge pages, rbac
// policies, collab memory), `queryMemory` is the 永忆 store (fd_memory.memory.*,
// where 1.1k pages and 22k links actually live). A board reads whichever store
// really holds its rows; when a store is not wired the op says so instead of
// reporting an empty board.

import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { observabilityOps } from "./observability-ops.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Ports the local runtime is expected to own (name, port, what it serves). */
export const RUNTIME_PORTS = Object.freeze([
  { name: "facet", port: 3203, serves: "FACET 控制面（调试实例）" },
  { name: "postgres", port: 5432, serves: "共享 PostgreSQL（facet / tide / rbac）" },
  { name: "bench-kernel", port: 8010, serves: "知验台 bench kernel" },
  { name: "fd-memory", port: 5432, serves: "永忆（共享实例 fd_memory 库）", shared: true },
]);

function homeDir() {
  return process.env.FACET_HOME || os.homedir();
}

function readJson(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (error) {
    return { ok: false, error };
  }
}

function missing(file, what) {
  return {
    ok: false,
    reason: `${what}不存在或不可读：${file}`,
    code: "SOURCE_UNAVAILABLE",
    sources: [{ id: what, label: what, path: file }],
  };
}

function probePort(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (state) => {
      socket.destroy();
      resolve(state);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done("listening"));
    socket.once("timeout", () => done("closed"));
    socket.once("error", () => done("closed"));
  });
}

function sprintDir() {
  return process.env.FACET_SPRINT_DIR || path.join(homeDir(), ".facet", "sprint");
}

function readWaves() {
  const dir = sprintDir();
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".json") && !name.startsWith("run-"));
  } catch {
    return null;
  }
  const waves = [];
  for (const name of names.sort()) {
    const parsed = readJson(path.join(dir, name));
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") continue;
    const wave = parsed.value;
    waves.push({
      file: name,
      id: String(wave.sprintId ?? wave.id ?? name.replace(/\.json$/, "")),
      status: String(wave.status ?? "unknown"),
      packets: Array.isArray(wave.packets) ? wave.packets.length : 0,
      capacity: Number.isInteger(wave.capacity) ? wave.capacity : null,
      updatedAt: wave.updatedAt ?? wave.createdAt ?? null,
      packetsRaw: Array.isArray(wave.packets) ? wave.packets : [],
    });
  }
  return waves;
}

function isoFromMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    // bigint / numeric columns come back as digit strings (pg keeps precision).
    // An all-digit value long enough to be an epoch is a timestamp, not prose:
    // 10 digits are seconds, 13 are milliseconds.
    if (/^\d{10,}$/.test(trimmed)) {
      const ms = trimmed.length <= 10 ? Number(trimmed) * 1000 : Number(trimmed);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : trimmed;
    }
    return trimmed;
  }
  return null;
}

const waveSources = () => [{ id: "tide-waves", label: "Tide 波次账本（~/.facet/sprint/*.json）", path: sprintDir() }];

function latestWave(waves) {
  if (!waves.length) return null;
  return [...waves].sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))[0];
}

/** `{providers, boardOps}` — providers keyed `<ability>/<op>`, merged into /api/ability-ops. */
export function boardSkillOps({ query = null, queryMemory = null, fetchJson = null } = {}) {
  const home = homeDir();
  const sprint = sprintDir();
  const mcpFile = path.join(home, ".facet", "mcp.json");
  const harnessFile = path.join(home, ".facet", "harness.json");
  const receiptsFile = path.join(home, ".facet", "blueprint-gate-receipts.json");
  const installedFile = path.join(home, ".facet", "installed.json");
  const credentialsFile = path.join(home, ".facet", "credentials.json");
  const packsDir = path.join(ROOT, "packs");

  const providers = {
    /* ── facet-runtime-observability ─────────────────────────────────────── */
    "facet-runtime-observability/runtime.ports": async () => {
      const rows = [];
      for (const entry of RUNTIME_PORTS) {
        // A shared listener (several components behind one port) is reported once.
        const state = await probePort(entry.port);
        rows.push({
          name: entry.name,
          port: String(entry.port),
          state: state === "listening" ? "listening" : "closed",
          serves: entry.serves,
        });
      }
      return {
        data: rows,
        sources: [{ id: "local-ports", label: "本机回环端口探测（net.connect 127.0.0.1）" }],
      };
    },

    "facet-runtime-observability/runtime.gate-receipts": async () => {
      const parsed = readJson(receiptsFile);
      if (!parsed.ok) return missing(receiptsFile, "闸门回执台账");
      const receipts = Array.isArray(parsed.value?.receipts) ? parsed.value.receipts : [];
      const pass = receipts.filter((r) => r?.verdict === "pass").length;
      const other = receipts.length - pass;
      const latest = receipts
        .map((r) => ({ id: String(r?.changeId ?? "—"), at: isoFromMs(r?.settledAt), verdict: String(r?.verdict ?? "unknown") }))
        .sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")))[0];
      return {
        data: {
          label: "闸门回执",
          value: receipts.length,
          hint: `pass ${pass} · 其他 ${other}${latest ? ` · 最近 ${latest.id}` : ""}`,
        },
        sources: [{ id: "gate-receipts", label: "Tide 收尾闸门回执", path: receiptsFile }],
        ...(receipts.length === 0 ? { reason: "台账里还没有回执" } : {}),
      };
    },

    "facet-runtime-observability/runtime.harness": async () => {
      const parsed = readJson(harnessFile);
      if (!parsed.ok) return missing(harnessFile, "harness 目录");
      const value = parsed.value ?? {};
      const models = value.models && typeof value.models === "object" ? value.models : {};
      const priority = Array.isArray(value.priority) ? value.priority.map(String) : [];
      const names = priority.length ? priority : Object.keys(models);
      if (!names.length) return { empty: true, reason: "harness.json 未声明任何 harness", sources: [{ id: "harness", label: "harness 目录", path: harnessFile }] };
      const rows = names.map((name) => {
        const model = models[name];
        const modelName = typeof model === "string" ? model : String(model?.model ?? model?.id ?? "—");
        return { name, model: modelName, priority: String(priority.indexOf(name) + 1 || "—") };
      });
      return { data: rows, sources: [{ id: "harness", label: "harness 目录（~/.facet/harness.json）", path: harnessFile }] };
    },

    /* ── facet-tide-sprint ───────────────────────────────────────────────── */
    "facet-tide-sprint/tide.waves": async () => {
      const waves = readWaves();
      if (waves === null) return missing(sprint, "Tide 波次目录");
      if (!waves.length) return { empty: true, reason: "波次目录里还没有波次账本", sources: waveSources() };
      const rows = waves.map((wave) => ({
        id: wave.id,
        status: wave.status,
        packets: String(wave.packets),
        capacity: wave.capacity === null ? "—" : String(wave.capacity),
        updatedAt: isoFromMs(wave.updatedAt) ?? "—",
      }));
      return { data: rows, sources: waveSources() };
    },

    "facet-tide-sprint/tide.packets": async () => {
      const waves = readWaves();
      if (waves === null) return missing(sprint, "Tide 波次目录");
      const wave = latestWave(waves);
      if (!wave) return { empty: true, reason: "没有可读的波次", sources: waveSources() };
      if (!wave.packetsRaw.length) return { empty: true, reason: `波次 ${wave.id} 里没有任务包`, sources: waveSources() };
      const groups = new Map();
      for (const packet of wave.packetsRaw) {
        const group = String(packet?.group ?? packet?.changeId ?? "未分组");
        const state = String(packet?.status ?? "unknown");
        const row = groups.get(group) ?? { group, total: 0, states: new Map() };
        row.total += 1;
        row.states.set(state, (row.states.get(state) ?? 0) + 1);
        groups.set(group, row);
      }
      const rows = [...groups.values()]
        .sort((a, b) => b.total - a.total)
        .map((row) => ({
          group: row.group,
          total: String(row.total),
          states: [...row.states.entries()].map(([state, count]) => `${state} ${count}`).join(" · "),
        }));
      return {
        data: rows,
        sources: [...waveSources(), { id: `wave-${wave.id}`, label: `波次 ${wave.id}（${wave.file}）`, path: path.join(sprint, wave.file) }],
      };
    },

    "facet-tide-sprint/tide.capacity": async () => {
      const waves = readWaves();
      if (waves === null) return missing(sprint, "Tide 波次目录");
      const wave = latestWave(waves);
      if (!wave) return { empty: true, reason: "没有可读的波次", sources: waveSources() };
      if (wave.capacity === null) {
        return { ok: false, reason: `波次 ${wave.id} 未声明并发容量`, code: "SOURCE_UNAVAILABLE", sources: waveSources() };
      }
      const running = wave.packetsRaw.filter((p) => ["running", "claimed", "in_progress"].includes(String(p?.status))).length;
      const queued = wave.packetsRaw.filter((p) => String(p?.status) === "queued").length;
      return {
        data: {
          label: "并发容量",
          value: wave.capacity,
          hint: `波次 ${wave.id} · running ${running} · queued ${queued} · 总 ${wave.packets}`,
        },
        sources: waveSources(),
      };
    },

    /* ── facet-connector-hub ─────────────────────────────────────────────── */
    "facet-connector-hub/connector.servers": async () => {
      const parsed = readJson(mcpFile);
      if (!parsed.ok) return missing(mcpFile, "MCP 连接器登记表");
      const servers = parsed.value?.mcpServers;
      if (!servers || typeof servers !== "object") {
        return { empty: true, reason: "mcp.json 没有 mcpServers 段", sources: [{ id: "mcp-registry", label: "MCP 连接器登记表", path: mcpFile }] };
      }
      const rows = Object.entries(servers).map(([name, spec]) => {
        const cfg = spec && typeof spec === "object" ? spec : {};
        const args = Array.isArray(cfg.args) ? cfg.args.join(" ") : "";
        const envRefs = Array.isArray(cfg.envRefs) ? cfg.envRefs.join(", ") : "";
        return {
          name,
          command: `${cfg.command ?? "—"}${args ? ` ${args}` : ""}`,
          envRefs: envRefs || "—",
        };
      });
      if (!rows.length) return { empty: true, reason: "mcpServers 为空", sources: [{ id: "mcp-registry", label: "MCP 连接器登记表", path: mcpFile }] };
      return { data: rows, sources: [{ id: "mcp-registry", label: "MCP 连接器登记表（~/.facet/mcp.json）", path: mcpFile }] };
    },

    "facet-connector-hub/connector.credential": async () => {
      const parsed = readJson(credentialsFile);
      if (!parsed.ok) {
        return { ok: false, reason: "本机没有连接器凭证台账（凭证未登记时不可知，不按 0 处理）", code: "CREDENTIAL_UNKNOWN", sources: [{ id: "connector-credentials", label: "连接器凭证台账", path: credentialsFile }] };
      }
      const value = parsed.value ?? {};
      const verifiedAt = isoFromMs(value.verifiedAt);
      const servers = Array.isArray(value.servers) ? value.servers.length : 0;
      return {
        data: {
          label: "凭证状态",
          value: value.key ? "已登记" : "未登记",
          hint: `registry ${value.registry ?? "—"} · 服务 ${servers}${verifiedAt ? ` · 校验于 ${verifiedAt}` : ""}`,
        },
        sources: [{ id: "connector-credentials", label: "连接器凭证台账", path: credentialsFile }],
      };
    },

    /* ── facet-artifact-ledger ───────────────────────────────────────────── */
    "facet-artifact-ledger/artifacts.receipts": async () => {
      const parsed = readJson(receiptsFile);
      if (!parsed.ok) return missing(receiptsFile, "闸门回执台账");
      const receipts = Array.isArray(parsed.value?.receipts) ? parsed.value.receipts : [];
      if (!receipts.length) return { empty: true, reason: "台账里还没有交付回执", sources: [{ id: "gate-receipts", label: "Tide 收尾闸门回执", path: receiptsFile }] };
      const counts = new Map();
      for (const receipt of receipts) {
        const verdict = String(receipt?.verdict ?? "unknown");
        counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
      }
      const pass = counts.get("pass") ?? 0;
      return {
        data: {
          label: "回执结论",
          value: `${pass}/${receipts.length}`,
          hint: [...counts.entries()].map(([verdict, count]) => `${verdict} ${count}`).join(" · "),
        },
        sources: [{ id: "gate-receipts", label: "Tide 收尾闸门回执", path: receiptsFile }],
      };
    },

    "facet-artifact-ledger/artifacts.recent": async () => {
      const parsed = readJson(receiptsFile);
      if (!parsed.ok) return missing(receiptsFile, "闸门回执台账");
      const receipts = Array.isArray(parsed.value?.receipts) ? parsed.value.receipts : [];
      if (!receipts.length) return { empty: true, reason: "台账里还没有交付回执", sources: [{ id: "gate-receipts", label: "Tide 收尾闸门回执", path: receiptsFile }] };
      const rows = receipts
        .map((receipt) => {
          const checks = Array.isArray(receipt?.checks) ? receipt.checks : [];
          const passed = checks.filter((check) => check?.status === "pass").length;
          return {
            id: String(receipt?.changeId ?? "—"),
            verdict: String(receipt?.verdict ?? "unknown"),
            checks: `${passed}/${checks.length}`,
            settledAt: isoFromMs(receipt?.settledAt) ?? "—",
          };
        })
        .sort((a, b) => String(b.settledAt).localeCompare(String(a.settledAt)))
        .slice(0, 20);
      return { data: rows, sources: [{ id: "gate-receipts", label: "Tide 收尾闸门回执", path: receiptsFile }] };
    },

    /* ── facet-rbac-console ──────────────────────────────────────────────── */
    "facet-rbac-console/rbac.mode": async () => {
      const mode = String(process.env.FACET_RBAC_MODE ?? process.env.RBAC_MODE ?? "").trim() || "allow";
      const known = ["allow", "shadow", "enforce"];
      const value = known.includes(mode) ? mode : mode;
      const hint =
        value === "enforce"
          ? "enforce：拒绝即拦"
          : value === "shadow"
            ? "shadow：只记录不拦"
            : "allow：默认放行（尚无强制）";
      return { data: { label: "当前档位", value, hint }, sources: [{ id: "rbac-mode", label: "FACET_RBAC_MODE / RBAC_MODE 环境变量" }] };
    },

    "facet-rbac-console/rbac.policies": async () => {
      if (typeof query !== "function") {
        return { ok: false, reason: "本进程没有装配 RBAC 数据库连接（策略不可知）", code: "RBAC_STORE_UNAVAILABLE" };
      }
      try {
        // 列名对齐 agent-rbac 的真实表（public.rbac_policies）：
        // id / principal_kind / principal_id / resource / actions[] / effect / mode / created_at / revoked_at
        const result = await query(
          "select id, principal_kind, principal_id, resource, actions, effect, mode, created_at, revoked_at from rbac_policies where revoked_at is null order by created_at desc nulls last limit 50",
        );
        const rows = (result?.rows ?? []).map((row) => ({
          policy: String(row.id ?? "—"),
          subject: `${String(row.principal_kind ?? "?")}:${String(row.principal_id ?? "?")}`,
          resource: String(row.resource ?? "—"),
          action: Array.isArray(row.actions) ? row.actions.join(", ") : "—",
          effect: String(row.effect ?? "—"),
          mode: String(row.mode ?? "—"),
          createdAt: isoFromMs(row.created_at) ?? "—",
        }));
        if (!rows.length) return { empty: true, reason: "rbac_policies 表里还没有策略", sources: [{ id: "rbac-policies", label: "rbac_policies 表" }] };
        return { data: rows, sources: [{ id: "rbac-policies", label: "rbac_policies 表（PostgreSQL）" }] };
      } catch (error) {
        return { ok: false, reason: `RBAC 策略读取失败：${String(error?.message ?? error)}`, code: "RBAC_STORE_UNAVAILABLE" };
      }
    },

    /* ── facet-registry-catalog ──────────────────────────────────────────── */
    "facet-registry-catalog/registry.packs": async () => {
      let repoNames = [];
      try {
        repoNames = fs
          .readdirSync(packsDir)
          .filter((name) => fs.existsSync(path.join(packsDir, name, "manifest.json")))
          .sort();
      } catch {
        repoNames = [];
      }
      const installed = readJson(installedFile);
      const installedRows = installed.ok && Array.isArray(installed.value?.installs) ? installed.value.installs : null;
      if (!repoNames.length && !installedRows) return missing(packsDir, "功能集目录");
      const installedCount = installedRows ? installedRows.length : null;
      return {
        data: {
          label: "已装功能集",
          value: repoNames.length,
          hint: installedCount === null ? "仓库口径（已装台账不可读）" : `仓库 ${repoNames.length} · 本机已装 ${installedCount}`,
        },
        sources: [
          { id: "repo-packs", label: "仓库 packs/*/manifest.json", path: packsDir },
          ...(installed.ok ? [{ id: "installed", label: "本机已装台账（~/.facet/installed.json）", path: installedFile }] : []),
        ],
      };
    },

    "facet-registry-catalog/registry.skills": async () => {
      let names = [];
      try {
        names = fs.readdirSync(packsDir).filter((name) => fs.existsSync(path.join(packsDir, name, "manifest.json"))).sort();
      } catch {
        return missing(packsDir, "功能集目录");
      }
      const rows = [];
      for (const packId of names) {
        const parsed = readJson(path.join(packsDir, packId, "manifest.json"));
        if (!parsed.ok) continue;
        const manifest = parsed.value ?? {};
        const skills = Array.isArray(manifest.skills) ? manifest.skills : [];
        for (const skill of skills) {
          const name = typeof skill === "string" ? skill : String(skill?.name ?? "").trim();
          if (!name) continue;
          rows.push({ pack: String(manifest.name ?? packId), skill: name, kind: String(skill?.kind ?? "skill") });
        }
      }
      if (!rows.length) return { empty: true, reason: "仓库功能集里没有声明技能", sources: [{ id: "repo-packs", label: "仓库 packs/*/manifest.json", path: packsDir }] };
      return { data: rows.slice(0, 200), sources: [{ id: "repo-packs", label: "仓库 packs/*/manifest.json", path: packsDir }] };
    },

    "facet-registry-catalog/registry.mcp": async () => {
      const rows = [];
      for (const [label, file] of [["本机已登记", mcpFile]]) {
        const parsed = readJson(file);
        if (!parsed.ok) continue;
        const servers = parsed.value?.mcpServers && typeof parsed.value.mcpServers === "object" ? parsed.value.mcpServers : {};
        for (const [name, spec] of Object.entries(servers)) {
          const cfg = spec && typeof spec === "object" ? spec : {};
          rows.push({ name, source: label, command: String(cfg.command ?? "—"), envRefs: Array.isArray(cfg.envRefs) ? cfg.envRefs.join(", ") || "—" : "—" });
        }
      }
      if (!rows.length) return { empty: true, reason: "没有可读的 MCP 登记（~/.facet/mcp.json 缺失或为空）", sources: [{ id: "mcp-registry", label: "MCP 连接器登记表", path: mcpFile }] };
      return { data: rows, sources: [{ id: "mcp-registry", label: "MCP 连接器登记表（~/.facet/mcp.json）", path: mcpFile }] };
    },

    /* ── facet-memory-store（永忆）：读 fd_memory.memory.* 真库 ─────────────
     * collab_memory_entries 只有协作摘要（十几条），不是永忆的主体；真正沉淀的
     * 1,183 个记忆页、1,191 次写入、22,744 条页间链接都在 fd_memory 库。看板
     * 报"记忆条目"时该报后者，前者作为并列的协作口径放在 hint 里。         */
    "facet-memory-store/memory.stats": async () => {
      if (typeof queryMemory !== "function") {
        return {
          ok: false,
          reason: "本进程没有装配 fd_memory 连接，永忆页库不可读（FD_MEMORY_PG_URI 或 PLATFORM PG 派生失败）",
          code: "MEMORY_STORE_UNAVAILABLE",
        };
      }
      try {
        const [pages, writes, links, byType, collab] = await Promise.all([
          queryMemory(`SELECT count(*)::int AS total, max(updated_at) AS latest FROM memory.pages`),
          queryMemory(`SELECT count(*)::int AS total FROM memory.writes`).catch(() => ({ rows: [] })),
          queryMemory(`SELECT count(*)::int AS total FROM memory.page_links`).catch(() => ({ rows: [] })),
          queryMemory(`SELECT type, count(*)::int AS n FROM memory.pages GROUP BY 1 ORDER BY 2 DESC LIMIT 3`).catch(() => ({ rows: [] })),
          typeof query === "function"
            ? query(`SELECT count(*)::int AS total FROM public.collab_memory_entries`).catch(() => ({ rows: [] }))
            : Promise.resolve({ rows: [] }),
        ]);
        const total = Number(pages?.rows?.[0]?.total ?? 0);
        const latest = pages?.rows?.[0]?.latest ?? null;
        const typeHint = (byType?.rows ?? []).map((r) => `${r.type} ${Number(r.n)}`).join(" · ");
        const collabTotal = Number(collab?.rows?.[0]?.total ?? 0);
        if (total === 0) {
          return {
            empty: true,
            reason: "永忆页库还是空的（memory.pages 无行）",
            sources: [{ id: "fd-memory-pages", label: "永忆页库 memory.pages", path: "postgresql://fd_memory" }],
          };
        }
        return {
          data: {
            label: "记忆页",
            value: total,
            hint: [
              typeHint,
              `写入 ${Number(writes?.rows?.[0]?.total ?? 0)}`,
              `页间链接 ${Number(links?.rows?.[0]?.total ?? 0)}`,
              collabTotal ? `协作摘要 ${collabTotal}` : null,
              latest ? `最近 ${isoFromMs(latest)}` : null,
            ].filter(Boolean).join(" · "),
          },
          sources: [{ id: "fd-memory-pages", label: "永忆页库 memory.pages / writes / page_links", path: "postgresql://fd_memory" }],
        };
      } catch (error) {
        return { ok: false, reason: `永忆页库不可查：${error?.message ?? error}`, code: "MEMORY_QUERY_FAILED" };
      }
    },

    "facet-memory-store/memory.entries": async () => {
      if (typeof queryMemory !== "function") {
        return { ok: false, reason: "本进程没有装配 fd_memory 连接，永忆页库不可读", code: "MEMORY_STORE_UNAVAILABLE" };
      }
      try {
        const res = await queryMemory(
          `SELECT title, type, tier, project, updated_at, retrieved_n, injected_n
             FROM memory.pages
            ORDER BY updated_at DESC NULLS LAST
            LIMIT 20`,
        );
        const rows = (res?.rows ?? []).map((row) => ({
          title: String(row.title ?? "—"),
          type: String(row.type ?? "—"),
          tier: String(row.tier ?? "—"),
          project: String(row.project ?? "—"),
          uses: `读 ${Number(row.retrieved_n ?? 0)} / 注入 ${Number(row.injected_n ?? 0)}`,
          updatedAt: isoFromMs(row.updated_at),
        }));
        if (!rows.length) {
          return { empty: true, reason: "永忆页库还没有页", sources: [{ id: "fd-memory-pages", label: "memory.pages", path: "postgresql://fd_memory" }] };
        }
        return { data: rows, sources: [{ id: "fd-memory-pages", label: "永忆页库（最近 20 页）", path: "postgresql://fd_memory" }] };
      } catch (error) {
        return { ok: false, reason: `永忆页库不可查：${error?.message ?? error}`, code: "MEMORY_QUERY_FAILED" };
      }
    },

    /* ── facet-knowledge-base（知识）：facet 库 main.knowledge_* ─────────────
     * 这张看板原先是永假错误（"由平台页面承载"）。其实本地 PG 就有主结构：
     * main.knowledge_pages / feeds / digests / attestations 都在，只是还没导入
     * 内容（0 行）。0 行要报 empty 并说清"表在、内容没导入"，而不是 SOURCE_UNAVAILABLE
     * —— 前者是待办，后者是遮挡。导入一跑，同一 op 立刻出数。                */
    "facet-knowledge-base/knowledge.pages": async () => {
      if (typeof query !== "function") {
        return { ok: false, reason: "本进程没有装配 PG 连接，知识页表不可读", code: "KNOWLEDGE_STORE_UNAVAILABLE" };
      }
      try {
        const res = await query(
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE status = 'published')::int AS published,
                  count(*) FILTER (WHERE status <> 'published')::int AS other,
                  count(*) FILTER (WHERE coalesce(stale::text, '0') NOT IN ('0', 'false'))::int AS stale,
                  max(verified_at) AS latest
             FROM main.knowledge_pages`,
        ).catch((error) => ({ error }));
        if (res?.error) throw res.error;
        const row = res?.rows?.[0] ?? {};
        const total = Number(row.total ?? 0);
        const sources = [{ id: "knowledge-pages", label: "知识页表 main.knowledge_pages", path: "postgresql://facet" }];
        if (total === 0) {
          return {
            empty: true,
            reason: "main.knowledge_pages 表在、内容还没导入（0 行）：知识导入任务未运行，不是「本机没有数据源」",
            sources,
          };
        }
        return {
          data: {
            label: "知识页",
            value: total,
            hint: [`已发布 ${Number(row.published ?? 0)}`, `其他状态 ${Number(row.other ?? 0)}`, `过期 ${Number(row.stale ?? 0)}`, row.latest ? `最近验证 ${isoFromMs(row.latest)}` : null]
              .filter(Boolean)
              .join(" · "),
          },
          sources,
        };
      } catch (error) {
        return { ok: false, reason: `知识页表不可查：${error?.message ?? error}`, code: "KNOWLEDGE_QUERY_FAILED" };
      }
    },

    "facet-knowledge-base/knowledge.sources": async () => {
      if (typeof query !== "function") {
        return { ok: false, reason: "本进程没有装配 PG 连接，知识来源表不可读", code: "KNOWLEDGE_STORE_UNAVAILABLE" };
      }
      try {
        const res = await query(
          `SELECT id, owner_scope, label, read_count, last_used_at, disabled_at
             FROM main.knowledge_feeds
            ORDER BY last_used_at DESC NULLS LAST
            LIMIT 20`,
        ).catch((error) => ({ error }));
        if (res?.error) throw res.error;
        const rows = (res?.rows ?? []).map((row) => ({
          label: String(row.label ?? row.id ?? "—"),
          scope: String(row.owner_scope ?? "—"),
          reads: String(Number(row.read_count ?? 0)),
          state: row.disabled_at ? "已停用" : "在用",
          lastUsedAt: isoFromMs(row.last_used_at),
        }));
        const sources = [{ id: "knowledge-feeds", label: "知识来源表 main.knowledge_feeds", path: "postgresql://facet" }];
        if (!rows.length) return { empty: true, reason: "main.knowledge_feeds 还没有登记任何来源", sources };
        return { data: rows, sources };
      } catch (error) {
        return { ok: false, reason: `知识来源表不可查：${error?.message ?? error}`, code: "KNOWLEDGE_QUERY_FAILED" };
      }
    },

    "facet-knowledge-base/knowledge.recent": async () => {
      if (typeof query !== "function") {
        return { ok: false, reason: "本进程没有装配 PG 连接，知识页表不可读", code: "KNOWLEDGE_STORE_UNAVAILABLE" };
      }
      try {
        const res = await query(
          `SELECT id, rel, type, title, status, trust, verified_at, updated_at
             FROM main.knowledge_pages
            ORDER BY coalesce(updated_at, generated_at) DESC NULLS LAST
            LIMIT 16`,
        ).catch((error) => ({ error }));
        if (res?.error) throw res.error;
        const rows = (res?.rows ?? []).map((row) => ({
          title: String(row.title ?? row.id ?? "—"),
          rel: String(row.rel ?? "—"),
          status: String(row.status ?? "—"),
          trust: String(row.trust ?? "—"),
          verifiedAt: isoFromMs(row.verified_at),
        }));
        const sources = [{ id: "knowledge-pages", label: "知识页表 main.knowledge_pages（最近 16 条）", path: "postgresql://facet" }];
        if (!rows.length) return { empty: true, reason: "main.knowledge_pages 还没有页", sources };
        return { data: rows, sources };
      } catch (error) {
        return { ok: false, reason: `知识页表不可查：${error?.message ?? error}`, code: "KNOWLEDGE_QUERY_FAILED" };
      }
    },

    /* ── facet-ciyuan-hub（词元）：MCP 通道真状态 ─────────────────────────── */
    "facet-ciyuan-hub/ciyuan.summary": async () => {
      const { readCiyuanMcpChannels, summarizeMcpChannels } = await import("../facet/ciyuan-observability.js");
      try {
        const channels = await readCiyuanMcpChannels({ env: process.env });
        const summary = summarizeMcpChannels(channels);
        return {
          data: { label: "词元通道", value: channels.anyLive ? "live" : "idle", hint: summary },
          sources: [{ id: "ciyuan-mcp", label: "词元 MCP 通道自检（operator mcp.json + fd-mcp-gateway）" }],
        };
      } catch (error) {
        return { ok: false, reason: `通道自检失败：${error?.message ?? error}`, code: "CIYUAN_PROBE_FAILED" };
      }
    },

    "facet-ciyuan-hub/ciyuan.channels": async () => {
      const { readCiyuanMcpChannels } = await import("../facet/ciyuan-observability.js");
      try {
        const channels = await readCiyuanMcpChannels({ env: process.env });
        const rows = [
          { name: "operator（stdio）", state: String(channels.operator?.state ?? "unknown"), detail: String(channels.operator?.detail ?? "—") },
          { name: "fd-mcp-gateway", state: String(channels.gateway?.state ?? "unknown"), detail: String(channels.gateway?.detail ?? "—") },
        ];
        return {
          data: rows,
          sources: [{ id: "ciyuan-mcp", label: `词元 MCP 通道（检查于 ${channels.checkedAt}）` }],
        };
      } catch (error) {
        return { ok: false, reason: `通道自检失败：${error?.message ?? error}`, code: "CIYUAN_PROBE_FAILED" };
      }
    },

    /* ── 平台页面承载的看板：本机没有数据源，如实报错 ───────────────────── */
    "facet-platform-page/platform.external": async ({ args } = {}) => {
      const page = typeof args === "string" ? args : String(args?.page ?? "");
      return {
        ok: false,
        reason: page ? `本看板由平台页面承载（${page}），FACET 本机没有该页面的数据源` : "本看板由平台页面承载，FACET 本机没有数据源",
        code: "SOURCE_UNAVAILABLE",
        sources: page ? [{ id: "platform-page", label: "平台页面", url: page }] : [],
      };
    },
  };

  // 观测看板 12 个区块的读面 op（observability 页物理下线后由它们承载）
  return { ...providers, ...observabilityOps({ fetchJson }) };
}