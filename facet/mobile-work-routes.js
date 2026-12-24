// ── Facet mobile work plane (multi-machine project control) ──────────────────
//
// One user, several machines, several projects. Each machine runs
// `facet work up --node <id>` (or the Windows FacetWorkNode task), declares
// which projects it hosts (`FACET_WORK_PROJECTS` = {projectId: workspacePath})
// and pulls work from the shared work store (PG). This module is the phone's
// control plane over that SAME facet work kernel — pack-agnostic, no pack
// names, no execution semantics of its own:
//
//   GET  /api/facet/mobile/machines          在线机器 + 能力/项目/harness + 当前任务
//   GET  /api/facet/mobile/projects          project → 哪些机器承载 + 最近任务
//   POST /api/facet/mobile/work              {project, prompt, node?, harness?} → 声明一张立即到期的 run-card
//   GET  /api/facet/mobile/work?project=     最近任务列表
//   GET  /api/facet/mobile/work/:taskId      任务详情（状态/裁决/输出/运行记录）
//   POST /api/facet/mobile/work/:taskId/cancel  取消任务
//
// Identity: the same `resolveUser` as every other facet mount; no user → 401.
// The card is claimed by whichever node hosts `requires.project` (and matches
// optional `requires.node`); the phone never talks to a machine directly.

import os from "node:os";
import path from "node:path";
import express from "express";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

const DEFAULT_TASK_TIMEOUT_SEC = 600;
const CARD_MIN_LEAD_MS = 1500;
const LIST_LIMIT_DEFAULT = 20;
const LIST_LIMIT_MAX = 100;

const qstr = (v) => (typeof v === "string" ? v.trim() : Array.isArray(v) ? String(v[0] ?? "").trim() : "");

function positiveInt(raw, fallback, max) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), max ?? Number.MAX_SAFE_INTEGER);
}

function rejectUnauthenticated(res) {
  return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
}

function sendWorkError(res, err) {
  const code = typeof err?.code === "string" && err.code ? err.code : "work_error";
  const status =
    code === "NO_TASK" ? 404 : code === "TERMINAL_STATE" || code === "ILLEGAL_TRANSITION" ? 409 : /^INVALID_|^USAGE/.test(code) ? 400 : 500;
  res.status(status).json({ ok: false, v: 1, code, error: typeof err?.message === "string" ? err.message : String(err) });
}

/** A phone-facing view of a work task: no internal lease bookkeeping noise. */
function viewTask(task) {
  if (!task) return null;
  const project = task.card?.requires?.project ?? null;
  return {
    id: task.id,
    title: task.card?.title ?? task.id,
    project,
    prompt: task.card?.input?.prompt ?? null,
    harness: task.card?.input?.harness ?? null,
    requestedBy: task.card?.input?.requestedBy ?? null,
    state: task.state,
    stateReason: task.stateReason ?? null,
    paused: task.paused === true,
    runs: task.runs ?? 0,
    createdAt: task.createdAt ?? null,
    updatedAt: task.updatedAt ?? null,
    lastRunAt: task.lastRunAt ?? null,
    lastRunState: task.lastRunState ?? null,
    nextAt: task.nextAt ?? null,
    node: task.leaseHolder ?? task.lastHolder ?? null,
    acceptance: task.acceptance ?? [],
    verdict: task.verdict ?? null,
    evidence: task.evidence ?? null,
    error: task.error ?? null,
  };
}

/** Default opener: one shared work book from env (same env the CLI reads). */
function defaultOpenWork() {
  const env = process.env;
  const root = typeof env.FACET_ROOT === "string" && env.FACET_ROOT.trim() ? env.FACET_ROOT.trim() : path.join(os.homedir(), ".facet");
  const storeUrl =
    typeof env.FACET_WORK_STORE_URL === "string" && env.FACET_WORK_STORE_URL.trim() ? env.FACET_WORK_STORE_URL.trim() : null;
  const backend =
    typeof env.FACET_WORK_STORE_BACKEND === "string" && env.FACET_WORK_STORE_BACKEND.trim()
      ? env.FACET_WORK_STORE_BACKEND.trim()
      : storeUrl
        ? "postgres"
        : "auto";
  const space = typeof env.FACET_WORK_SPACE === "string" && env.FACET_WORK_SPACE.trim() ? env.FACET_WORK_SPACE.trim() : "default";
  const store = createWorkStore({ dir: path.join(root, "work"), backend, url: storeUrl });
  const engine = createWorkEngine({ store, space });
  return { engine, store, space, close: () => store.close() };
}

export function registerMobileWorkRoutes(app, { resolveUser, openWork = null } = {}) {
  const opener = typeof openWork === "function" ? openWork : defaultOpenWork;
  const auth = (req, res) => {
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    if (!user) {
      rejectUnauthenticated(res);
      return null;
    }
    return user;
  };
  const withWork = async (fn) => {
    const work = await opener();
    try {
      return await fn(work);
    } finally {
      try {
        if (typeof work?.close === "function") await work.close();
      } catch {
        /* a failed close must not mask the route's answer */
      }
    }
  };

  // ── machines ─────────────────────────────────────────────────────────────
  app.get("/api/facet/mobile/machines", async (req, res) => {
    if (!auth(req, res)) return;
    try {
      const body = await withWork(({ engine }) => {
        const now = Date.now();
        const nodes = engine.nodes({ now });
        const tasks = engine.list();
        const machines = nodes
          .map((n) => {
            const current = tasks.find(
              (t) => (t.state === "working" || t.state === "leased") && t.leaseHolder === n.nodeId,
            );
            return {
              node: n.nodeId,
              nodeId: n.nodeId,
              hostname: n.hostname ?? null,
              os: n.os ?? null,
              capabilities: n.capabilities ?? [],
              projects: n.projects ?? [],
              harness: n.harness ?? null,
              status: n.status,
              heartbeatAt: typeof n.heartbeatAt === "number" ? new Date(n.heartbeatAt).toISOString() : n.heartbeatAt ?? null,
              currentTask: current ? { id: current.id, project: current.card?.requires?.project ?? null } : null,
            };
          })
          .sort((a, b) => a.node.localeCompare(b.node));
        return { ok: true, v: 1, space: engine.space, now: new Date(now).toISOString(), machines };
      });
      res.json(body);
    } catch (err) {
      sendWorkError(res, err);
    }
  });

  // ── projects ─────────────────────────────────────────────────────────────
  app.get("/api/facet/mobile/projects", async (req, res) => {
    if (!auth(req, res)) return;
    try {
      const body = await withWork(({ engine }) => {
        const now = Date.now();
        const nodes = engine.nodes({ now });
        const tasks = engine.list();
        const byProject = new Map();
        const ensure = (id) => {
          if (!byProject.has(id)) byProject.set(id, { project: id, hosted: false, machines: [], recent: [] });
          return byProject.get(id);
        };
        for (const n of nodes) {
          for (const project of n.projects ?? []) {
            const entry = ensure(project);
            entry.hosted = true;
            entry.machines.push({ node: n.nodeId, status: n.status, harness: n.harness ?? null });
          }
        }
        const sorted = tasks
          .filter((t) => typeof t.card?.requires?.project === "string" && t.card.requires.project)
          .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
        for (const t of sorted) {
          const entry = ensure(t.card.requires.project);
          if (entry.recent.length < 5) {
            entry.recent.push({ id: t.id, title: t.card?.title ?? t.id, state: t.state, at: t.createdAt ?? null });
          }
        }
        const projects = [...byProject.values()]
          .map((entry) => ({
            ...entry,
            machines: entry.machines.sort((a, b) => a.node.localeCompare(b.node)),
            online: entry.machines.some((m) => m.status === "online"),
          }))
          .sort((a, b) => a.project.localeCompare(b.project));
        return { ok: true, v: 1, space: engine.space, projects };
      });
      res.json(body);
    } catch (err) {
      sendWorkError(res, err);
    }
  });

  // ── dispatch a card to a project ─────────────────────────────────────────
  app.post("/api/facet/mobile/work", express.json(), async (req, res) => {
    const user = auth(req, res);
    if (!user) return;
    const project = qstr(req.body?.project);
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    const wantNode = qstr(req.body?.node);
    const wantHarness = qstr(req.body?.harness);
    const wantTitle = qstr(req.body?.title);
    const timeoutSec = positiveInt(req.body?.timeoutSec, DEFAULT_TASK_TIMEOUT_SEC);
    if (!project) return res.status(400).json({ ok: false, v: 1, code: "invalid_request", error: "project is required" });
    if (!prompt) return res.status(400).json({ ok: false, v: 1, code: "invalid_request", error: "prompt is required" });
    try {
      const body = await withWork(({ engine, space }) => {
        const now = Date.now();
        const nodes = engine.nodes({ now });
        const hosting = nodes.filter((n) => Array.isArray(n.projects) && n.projects.includes(project));
        const hostedProjects = [...new Set(nodes.flatMap((n) => n.projects ?? []))].sort();
        if (wantNode) {
          const pinned = hosting.find((n) => n.nodeId === wantNode);
          if (!pinned) {
            const err = Object.assign(new Error(`node '${wantNode}' does not host project '${project}'`), { code: "node_unavailable" });
            throw err;
          }
        }
        if (hosting.length === 0) {
          const err = Object.assign(new Error(`no node hosts project '${project}'`), { code: "project_unhosted", hostedProjects });
          throw err;
        }
        const eligible = hosting.filter((n) => n.status === "online");
        if (eligible.length === 0) {
          const err = Object.assign(new Error(`all nodes hosting project '${project}' are offline`), { code: "project_node_offline" });
          throw err;
        }
        const chosen =
          (wantNode ? eligible.find((n) => n.nodeId === wantNode) : null) ??
          (wantHarness ? eligible.find((n) => n.harness === wantHarness) : null) ??
          eligible[0];
        if (wantHarness && chosen.harness && chosen.harness !== wantHarness) {
          const err = Object.assign(new Error(`node '${chosen.nodeId}' runs harness '${chosen.harness}', not '${wantHarness}'`), {
            code: "harness_mismatch",
            nodeHarness: chosen.harness,
          });
          throw err;
        }
        if (wantNode && wantHarness && !chosen.harness) {
          // The node never advertised a harness name; the requested harness
          // cannot be verified against it, so refuse rather than guess.
          const err = Object.assign(new Error(`node '${chosen.nodeId}' did not advertise a harness`), { code: "harness_unknown" });
          throw err;
        }
        const harness = wantHarness || chosen.harness || null;
        const taskId = `m-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const title = wantTitle || (prompt.length > 60 ? `${prompt.slice(0, 60)}…` : prompt);
        const card = {
          schema: "run-card/1",
          id: taskId,
          title,
          input: { prompt, requestedBy: user.email ?? null, ...(harness ? { harness } : {}) },
          requires: { kinds: ["harness"], capabilities: [], project, ...(wantNode ? { node: wantNode } : {}) },
          acceptance: [{ id: "normal-end", kind: "command-succeeds" }],
          budget: {},
          deadline: { seconds_max: timeoutSec },
          allowed_harnesses: harness ? [harness] : [],
          cadence: { at: new Date(now + CARD_MIN_LEAD_MS).toISOString() },
        };
        const task = engine.declare(card, { now });
        return {
          ok: true,
          v: 1,
          taskId: task.id,
          project,
          node: chosen.nodeId,
          harness,
          task: viewTask(task),
          space: space ?? engine.space,
        };
      });
      res.status(201).json(body);
    } catch (err) {
      const code = err?.code;
      if (code === "project_unhosted" || code === "node_unavailable" || code === "project_node_offline") {
        return res.status(409).json({ ok: false, v: 1, code, error: err.message, hostedProjects: err.hostedProjects ?? undefined });
      }
      if (code === "harness_mismatch" || code === "harness_unknown") {
        return res.status(400).json({ ok: false, v: 1, code, error: err.message, nodeHarness: err.nodeHarness ?? undefined });
      }
      sendWorkError(res, err);
    }
  });

  // ── recent tasks ─────────────────────────────────────────────────────────
  app.get("/api/facet/mobile/work", async (req, res) => {
    if (!auth(req, res)) return;
    const project = qstr(req.query.project);
    const limit = positiveInt(req.query.limit, LIST_LIMIT_DEFAULT, LIST_LIMIT_MAX);
    try {
      const body = await withWork(({ engine }) => {
        const tasks = engine
          .list()
          .filter((t) => !project || t.card?.requires?.project === project)
          .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))
          .slice(0, limit);
        return { ok: true, v: 1, space: engine.space, project: project || null, tasks: tasks.map(viewTask) };
      });
      res.json(body);
    } catch (err) {
      sendWorkError(res, err);
    }
  });

  // ── task detail ──────────────────────────────────────────────────────────
  app.get("/api/facet/mobile/work/:taskId", async (req, res) => {
    if (!auth(req, res)) return;
    const taskId = qstr(req.params.taskId);
    try {
      const body = await withWork(({ engine, store }) => {
        const task = engine.get(taskId);
        if (!task) {
          const err = Object.assign(new Error(`no work task '${taskId}'`), { code: "NO_TASK" });
          throw err;
        }
        const ledger = typeof store?.listRecords === "function" ? store.listRecords("ledger", { taskId }) : [];
        const runs = typeof store?.listRecords === "function" ? store.listRecords("run", { taskId }) : [];
        const last = ledger[ledger.length - 1] ?? null;
        return {
          ok: true,
          v: 1,
          task: viewTask(task),
          output: typeof last?.output === "string" ? last.output : null,
          ledger: ledger.slice(-10),
          runs: runs.slice(-10),
        };
      });
      res.json(body);
    } catch (err) {
      sendWorkError(res, err);
    }
  });

  // ── cancel ───────────────────────────────────────────────────────────────
  app.post("/api/facet/mobile/work/:taskId/cancel", express.json(), async (req, res) => {
    if (!auth(req, res)) return;
    const taskId = qstr(req.params.taskId);
    try {
      const body = await withWork(({ engine }) => {
        const task = engine.cancel(taskId, { now: Date.now() });
        if (!task) {
          const err = Object.assign(new Error(`no work task '${taskId}'`), { code: "NO_TASK" });
          throw err;
        }
        return { ok: true, v: 1, task: viewTask(task) };
      });
      res.json(body);
    } catch (err) {
      sendWorkError(res, err);
    }
  });
}