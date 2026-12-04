// ── 记忆读面 + 浏览 API（add-unified-memory-and-outputs 3.3 / 4.1）───────────
//
// 壹座「记忆」面板与萬星 console 部署者视角共用同一条代理：以调用者身份的
// person 令牌（owner 自视）或受信 platform lane（deployer 看 d/）读 fd-memory
// 的 visibility 读面（/memory）：scope/layer/tier/tag/time 筛选语义与
// fd-memory 现状全同，本层只做身份解析与透传，不再多建一套查询语言。

import { createHmac } from "node:crypto";
import { cellMemoryConfig, personTokenFor, memberTokenFor } from "@finddatatechnology/yongyi-client";
import * as dbModule from "../../db.js";
import { memoryRows, unexecutedMemory, declarationFor } from "../../lib/pack-memory.js";
import { packMemoryRootKey } from "../../lib/pack-memory-policy.js";
import { coordinateOf } from "../../lib/fleet-memory-coordinate.js";
import { promoteMemoryPage, PromotionNotFound } from "../../memory-promote.js";
import { getFleetDatabase } from "./fleets-db.js";

// Team promotion authorization (promote-team-memory-to-team-knowledge D2):
// owner-only by default. An explicit env allowlist is the only wider path —
// there is no user↔member mapping to consult, so "reachable by any logged-in
// user" would be an accidental open door, not a member check.
function memberPromotionAllowed(email) {
  const allowed = String(process.env.MEMORY_FLEET_PROMOTE_MEMBERS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return allowed.includes(String(email || "").toLowerCase());
}

function intParam(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

// The paas half of team-to-team-memory-sharing: a fleet root's grant/audit
// calls must carry a short-lived HMAC assertion the memory service verifies
// (base64url(JSON{fleetId, owner, exp}) + "." + base64url(HMAC-SHA256)).
// Without FD_MEMORY_GATEWAY_SECRET (the same value the memory service holds)
// team sharing fails closed — a bare deployment token must never be enough.
function fleetOwnerAssertion(fleetId, ownerEmail, secret, nowMs = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ fleetId, owner: ownerEmail, exp: Math.floor(nowMs / 1000) + 60 })).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function registerMemoryRoutes(ctx) {
  const { app } = ctx;
  // Injection seam for the declaration preview: an ESM namespace object cannot be
  // monkeypatched, and a test that had to install a real pack into a real DB would
  // be testing the fixture, not this route. Absent ⇒ the real store
  // (same pattern as `deps.syncMemoryPolicy` in fleet-provisioner).
  const getInstalledPack = typeof ctx?.getInstalledPack === "function" ? ctx.getInstalledPack : dbModule.getInstalledPack;
  // Same test seam as getInstalledPack: the team route's guards are exercised
  // without standing up a real fd-memory MCP endpoint.
  const promotePage = typeof ctx?.promoteMemoryPage === "function" ? ctx.promoteMemoryPage : promoteMemoryPage;
  // Team-sharing seams: the fleet store and the member-token minter are
  // exercised without a real fleet DB / memory mint endpoint in tests.
  const getFleetDb = typeof ctx?.getFleetDatabase === "function" ? ctx.getFleetDatabase : getFleetDatabase;
  const mintMemberToken = typeof ctx?.mintMemberToken === "function" ? ctx.mintMemberToken : memberTokenFor;

  // GET /api/memory/entries — owner 范围（person 令牌，fd-memory 侧按 scope
  // 解析本人 root）。same 原生语义：agent 令牌不入此面。
  app.get("/api/memory/entries", async (req, res) => {
    try {
      const cfg = cellMemoryConfig(process.env);
      if (!cfg) return res.status(503).json({ error: "记忆服务未配置", code: "memory_not_configured" });
      const email = req.user?.email ?? null;
      if (!email) return res.status(401).json({ error: "未登录", code: "unauthenticated" });
      const token = await personTokenFor(cfg, email);
      if (!token) return res.status(503).json({ error: "记忆令牌不可用", code: "memory_unavailable" });
      const q = req.query ?? {};
      const u = new URL(`${cfg.url}/memory`);
      // project 透传（add-memory-visible-ux 任务 4）：fd-memory visibility 面
      // 原生支持 project 参数，本层只透传不加解——非空字符串才带，缺省不带
      // （不带该键的字节与改动前逐字节一致，回滚零差）。
      for (const [k, v] of [
        ["scope", q.scope], ["layer", q.layer], ["tier", q.tier], ["since", q.since], ["until", q.until],
        ["project", q.project],
      ]) {
        if (typeof v === "string" && v.trim()) u.searchParams.set(k, v.trim());
      }
      const tagParam = typeof q.tag === "string" && q.tag.trim() ? q.tag.split(",").map((t) => t.trim()).filter(Boolean) : [];
      for (const tag of tagParam) u.searchParams.append("tag", tag);
      u.searchParams.set("limit", String(intParam(q.limit, 50, 1, 200)));
      u.searchParams.set("offset", String(intParam(q.offset, 0, 0, 1_000_000)));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const r = await fetch(u, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
        if (!r.ok) return res.status(502).json({ error: `记忆读面 HTTP ${r.status}`, code: "memory_read_failed" });
        const doc = await r.json();
        return res.json(Array.isArray(doc) ? { items: doc } : doc);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      // degrade-open：面板显示降级态，不影响其它功能。
      return res.status(503).json({ error: String(err?.message ?? err), code: "memory_unavailable" });
    }
  });

  // POST /api/memory/promote — 把一条记忆页晋升为知识库草稿
  // (openspec: memory-to-knowledge-promotion). 读用 person 令牌；越界/不存在
  // 一律回 404，不确认存在性；记忆服务不可用时不写任何知识页。
  app.post("/api/memory/promote", async (req, res) => {
    try {
      const cfg = cellMemoryConfig(process.env);
      if (!cfg) return res.status(503).json({ error: "记忆服务未配置", code: "memory_not_configured" });
      const email = req.user?.email ?? null;
      if (!email) return res.status(401).json({ error: "未登录", code: "unauthenticated" });
      const path = typeof req.body?.path === "string" ? req.body.path.trim() : "";
      if (!path) return res.status(400).json({ error: "path_required", code: "path_required" });
      const token = await personTokenFor(cfg, email);
      if (!token) return res.status(503).json({ error: "记忆令牌不可用", code: "memory_unavailable" });
      const promoted = await promoteMemoryPage({ cfg, token, path });
      res.json({ page: promoted, created: promoted.created });
    } catch (err) {
      if (err instanceof PromotionNotFound || /not_found|forbidden_project/.test(String(err?.message))) {
        return res.status(404).json({ error: "memory page not found", code: "not_found" });
      }
      return res.status(503).json({ error: String(err?.message ?? err), code: "promotion_failed" });
    }
  });

  // POST /api/memory/fleet-promote — 把一条团队共享记忆页晋升为该团队知识空间
  // 的草稿 (openspec: promote-team-memory-to-team-knowledge).
  //
  // 读走舰队作用域令牌（namespace d/<fleetId>/shared），目标空间来自团队的
  // knowledge profile；来源 `memory:fleet:<fleetId>:<path>` 与个人晋升的
  // `memory:<path>` 分开，幂等互不串。写的是 draft，不自动提升信任档。
  // 授权：团队主人默认；成员需经 MEMORY_FLEET_PROMOTE_MEMBERS 显式放行。
  // 跨团队（显式目的地与团队空间不一致）与非授权一律拒绝，不写任何条目。
  app.post("/api/memory/fleet-promote", async (req, res) => {
    try {
      const cfg = cellMemoryConfig(process.env);
      if (!cfg) return res.status(503).json({ error: "记忆服务未配置", code: "memory_not_configured" });
      const email = req.user?.email ?? null;
      if (!email) return res.status(401).json({ error: "未登录", code: "unauthenticated" });
      const fleetId = typeof req.body?.fleetId === "string" ? req.body.fleetId.trim() : "";
      if (!fleetId) return res.status(400).json({ error: "fleetId_required", code: "fleetId_required" });
      const path = typeof req.body?.path === "string" ? req.body.path.trim() : "";
      if (!path) return res.status(400).json({ error: "path_required", code: "path_required" });

      const fleet = getFleetDatabase().getFleet(fleetId);
      if (!fleet) return res.status(404).json({ error: "fleet not found", code: "fleet_not_found" });
      if (fleet.ownerEmail !== email && !memberPromotionAllowed(email)) {
        return res.status(403).json({ error: "团队主人或经显式授权的成员才能晋升", code: "not_authorized" });
      }

      // The team knowledge space rides the fleet's knowledge profile (D1). An
      // explicit `project` is the D4 pre-boundary fallback — but when the
      // fleet already has a space, a different one is a cross-team write.
      const requestedProject = typeof req.body?.project === "string" ? req.body.project.trim() : "";
      const fleetSpace = ctx.fleetKnowledgeProfile?.(fleetId, null)?.profile?.project ?? null;
      if (fleetSpace && requestedProject && requestedProject !== fleetSpace) {
        return res.status(403).json({ error: "目标空间不属于该团队", code: "cross_team" });
      }
      const project = requestedProject || fleetSpace;
      if (!project) return res.status(400).json({ error: "knowledge_space_required", code: "knowledge_space_required" });

      // Fleet-scoped token: the namespace bounds both the read and the reach
      // (d/<fleetId>/shared), never the caller's person namespace.
      const token = await memberTokenFor(cfg, { packId: fleetId, memberId: "shared", ownerEmail: fleet.ownerEmail });
      if (!token) return res.status(503).json({ error: "记忆令牌不可用", code: "memory_unavailable" });
      const promoted = await promotePage({
        cfg,
        token,
        path,
        project,
        resource: `memory:fleet:${fleetId}:${path}`,
        by: `human:${email}`,
      });
      res.json({ page: promoted, created: promoted.created });
    } catch (err) {
      if (err instanceof PromotionNotFound || /not_found|forbidden_project/.test(String(err?.message))) {
        return res.status(404).json({ error: "memory page not found", code: "not_found" });
      }
      return res.status(503).json({ error: String(err?.message ?? err), code: "promotion_failed" });
    }
  });

  // GET /api/memory/promotions — 待确认晋升面（add-tier-promotion-candidates
  // 5.1）：AI 只提议，人接受/忽略。owner 身份走 person 令牌，与 /entries 同缝。
  app.get("/api/memory/promotions", async (req, res) => {
    try {
      const cfg = cellMemoryConfig(process.env);
      if (!cfg) return res.status(503).json({ error: "记忆服务未配置", code: "memory_not_configured" });
      const email = req.user?.email ?? null;
      if (!email) return res.status(401).json({ error: "未登录", code: "unauthenticated" });
      const token = await personTokenFor(cfg, email);
      if (!token) return res.status(503).json({ error: "记忆令牌不可用", code: "memory_unavailable" });
      const u = new URL(`${cfg.url}/memory/promotions`);
      if (typeof req.query?.scope === "string" && req.query.scope.trim()) u.searchParams.set("scope", req.query.scope.trim());
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const r = await fetch(u, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
        if (!r.ok) return res.status(502).json({ error: `晋升读面 HTTP ${r.status}`, code: "memory_read_failed" });
        return res.json(await r.json());
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return res.status(503).json({ error: String(err?.message ?? err), code: "memory_unavailable" });
    }
  });

  // POST /api/memory/promotions/{accept,ignore} — 人的手势。接受才翻 tier
  // （且 tier_origin=human，fd-memory 侧强制）；忽略进冷却。body {path}。
  for (const gesture of ["accept", "ignore"]) {
    app.post(`/api/memory/promotions/${gesture}`, async (req, res) => {
      try {
        const cfg = cellMemoryConfig(process.env);
        if (!cfg) return res.status(503).json({ error: "记忆服务未配置", code: "memory_not_configured" });
        const email = req.user?.email ?? null;
        if (!email) return res.status(401).json({ error: "未登录", code: "unauthenticated" });
        const token = await personTokenFor(cfg, email);
        if (!token) return res.status(503).json({ error: "记忆令牌不可用", code: "memory_unavailable" });
        const path = typeof req.body?.path === "string" ? req.body.path.trim() : "";
        if (!path) return res.status(400).json({ error: "path_required", code: "path_required" });
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const r = await fetch(`${cfg.url}/memory/promotions/${gesture}`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ path }),
            signal: controller.signal,
          });
          const doc = await r.json().catch(() => ({}));
          if (!r.ok && r.status !== 409) return res.status(502).json({ error: `晋升手势 HTTP ${r.status}`, code: "memory_gesture_failed", ...doc });
          return res.status(r.status === 409 ? 409 : 200).json(doc);
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        return res.status(503).json({ error: String(err?.message ?? err), code: "memory_unavailable" });
      }
    });
  }

  // GET /api/memory/deployer-entries?fleetId=<id> — 万星 console 部署者视角：
  // platform lane + 由 fleetId 推导的根。
  //
  // 根是舰队根 `d-<fleetId>`，不是 pack 根 `d-<packId>`：两个用户部署同一个
  // pack 是两个舰队，成员令牌也是按 `d/<fleetId>/<memberId>` 铸的，所以舰队根
  // 才是各读各自的边界。只收 fleetId 并要求请求者就是该舰队 owner；平台令牌能
  // 读所有根，绝不能把调用方给的 rootKey 透传。
  app.get("/api/memory/deployer-entries", async (req, res) => {
    try {
      const cfg = cellMemoryConfig(process.env);
      if (!cfg) return res.status(503).json({ error: "记忆服务未配置", code: "memory_not_configured" });
      const email = req.user?.email ?? null;
      if (!email) return res.status(401).json({ error: "未登录", code: "unauthenticated" });
      const fleetId = typeof req.query?.fleetId === "string" ? req.query.fleetId.trim() : "";
      const coord = coordinateOf(fleetId, "shared");
      if (!coord) {
        return res.status(400).json({ error: "fleetId 缺失或形状非法", code: "fleet_id_invalid" });
      }
      const fleet = getFleetDb().getFleet(fleetId);
      if (!fleet || fleet.ownerEmail !== email) {
        return res.status(404).json({ error: "Fleet not found", code: "not_your_fleet" });
      }
      const rootKey = coord.root;
      const platformToken = process.env.CELL_MEMORY_PLATFORM_TOKEN ?? "";
      if (!platformToken) return res.status(503).json({ error: "记忆平台令牌未配置", code: "memory_unavailable" });
      const q = req.query ?? {};
      const u = new URL(`${cfg.url}/memory`);
      u.searchParams.set("rootKey", rootKey);
      for (const [k, v] of [["scope", q.scope], ["layer", q.layer], ["tier", q.tier], ["since", q.since], ["until", q.until]]) {
        if (typeof v === "string" && v.trim()) u.searchParams.set(k, v.trim());
      }
      u.searchParams.set("limit", String(intParam(q.limit, 50, 1, 200)));
      u.searchParams.set("offset", String(intParam(q.offset, 0, 0, 1_000_000)));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const r = await fetch(u, { headers: { authorization: `Bearer ${platformToken}` }, signal: controller.signal });
        if (!r.ok) return res.status(502).json({ error: `记忆读面 HTTP ${r.status}`, code: "memory_read_failed" });
        const doc = await r.json();
        return res.json(Array.isArray(doc) ? { items: doc } : doc);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return res.status(503).json({ error: String(err?.message ?? err), code: "memory_unavailable" });
    }
  });

  // GET /api/memory/policy?packId=<id> — 处理策略读面（add-pack-memory-
  // declaration 3.3/4.x）：fd-memory `/policy` 的四列（declared /
  // inherited_from / effective / executed）+ 未执行清单，按 pack 记忆根解析。
  //
  // 三处是刻意的：
  //   · 只收 `packId`，根键由 `packMemoryRootKey()` 推出来 —— 让调用方自己指定
  //     rootKey 就等于让它指定「写进谁的 store」，与 `store.home` 只收枚举同一条边界。
  //   · 响应带 `policy_root`：策略作用域是 pack 根，不是某一个 fleet 行（同一 pack
  //     被不同所有者各落地一个团队时共用这一份）。读面必须让人看得出作用域。
  //   · 用 platform lane（与 /deployer-entries 同缝），但**额外要求已登录**：
  //     这条比邻居更严，因为新面不该比既有的更宽。
  app.get("/api/memory/policy", async (req, res) => {
    try {
      const cfg = cellMemoryConfig(process.env);
      if (!cfg) return res.status(503).json({ error: "记忆服务未配置", code: "memory_not_configured" });
      if (!req.user?.email) return res.status(401).json({ error: "未登录", code: "unauthenticated" });
      const packId = typeof req.query?.packId === "string" ? req.query.packId.trim() : "";
      const rootKey = packMemoryRootKey(packId);
      if (!rootKey) {
        return res.status(400).json({
          error: "packId 缺失或形状非法（字母数字_-，1-64 字符）",
          code: "pack_id_invalid",
        });
      }
      const platformToken = process.env.CELL_MEMORY_PLATFORM_TOKEN ?? "";
      if (!platformToken) return res.status(503).json({ error: "记忆平台令牌未配置", code: "memory_unavailable" });
      const u = new URL(`${cfg.url}/policy`);
      u.searchParams.set("rootKey", rootKey);
      const project = typeof req.query?.project === "string" ? req.query.project.trim() : "";
      if (project) u.searchParams.set("project", project);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const r = await fetch(u, { headers: { authorization: `Bearer ${platformToken}` }, signal: controller.signal });
        if (!r.ok) return res.status(502).json({ error: `策略读面 HTTP ${r.status}`, code: "memory_read_failed" });
        const doc = await r.json();
        // `scope: "pack"` + `policy_root` 一起出现，是为了让 UI 不可能把它渲染成
        // 「只影响本合同」——那是 D8 明确禁止的表述。
        return res.json({ ...doc, packId, policy_root: rootKey, scope: "pack" });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return res.status(503).json({ error: String(err?.message ?? err), code: "memory_unavailable" });
    }
  });

  // GET /api/memory/declaration?packId=<id> — 四轴声明预览
  // （fix-memory-axes-executed-truth / pack-memory-declaration「四列读面」）
  //
  // 与上一条 `/api/memory/policy` 分工明确：**这条回答「pack 要求什么」，那条回答
  // 「记忆服务里存着什么」**。两者不能混成一份响应，理由有两条：
  //   · 预览的数据来自**已安装的 manifest**，记忆服务挂掉也必须照常出表——把两者
  //     绑在一起，服务一坏预览就变成一张全默认的表，那会被读成「这个 pack 什么都没声明」。
  //   · process 轴的两个来源会不一致（pack 声明 vs 服务里实际存的行），混在一起后
  //     没人能分清「声明了没生效」与「生效值来自上一层」。
  //
  // 边界与 policy 读面同一条：只收 `packId`，根键由 `packMemoryRootKey()` 推出；
  // 调用方给 `rootKey` 一律忽略——让它指定「写进谁的 store」就等于绕过 pack 边界。
  //
  // `executed` 只在能指出消费方时为 true：本版本只有 `process.distill` 有消费方，
  // 三个作者侧轴（store/read/write）与 promote_after/cold_after_days 都如实标未执行。
  app.get("/api/memory/declaration", async (req, res) => {
    try {
      if (!req.user?.email) return res.status(401).json({ error: "未登录", code: "unauthenticated" });
      const packId = typeof req.query?.packId === "string" ? req.query.packId.trim() : "";
      const rootKey = packMemoryRootKey(packId);
      if (!rootKey) {
        return res.status(400).json({
          error: "packId 缺失或形状非法（字母数字_-，1-64 字符）",
          code: "pack_id_invalid",
        });
      }
      const installed = getInstalledPack(packId);
      if (!installed?.manifest) {
        // 不返回一张全默认的表：那与「声明了默认值」逐字同形，正是本变更要消灭的
        // 「看起来正常」。
        return res.status(404).json({ error: `pack '${packId}' is not installed here`, code: "pack_not_installed" });
      }
      const rows = memoryRows([["pack", declarationFor(installed.manifest)]]);
      return res.json({
        packId,
        version: installed.version ?? null,
        policy_root: rootKey,
        scope: "pack",
        source: "declaration",
        rows,
        not_executed: unexecutedMemory(rows),
      });
    } catch (err) {
      return res.status(503).json({ error: String(err?.message ?? err), code: "memory_unavailable" });
    }
  });

  // ── Team-to-team shared memory (team-to-team-memory-sharing 3.1/3.3) ──────
  //
  // The owner of a fleet may grant its `shared` partition to another team or
  // person, revoke it, audit who read it, and list current grantees. Every
  // call is owner-scoped here AND carries the short-lived HMAC assertion
  // fd-memory verifies; a deployment token alone is never enough. Read-only,
  // shared-only, and immediately revocable are enforced by the service.
  //
  // `withTeamOwner` resolves config + fleet + owner + token + assertion once
  // so the three routes cannot drift on the security checks.
  async function withTeamOwner(req, res, run) {
    try {
      const cfg = cellMemoryConfig(process.env);
      if (!cfg) return res.status(503).json({ error: "记忆服务未配置", code: "memory_not_configured" });
      const fleetId =
        typeof req.body?.fleetId === "string" ? req.body.fleetId.trim()
          : typeof req.query?.fleetId === "string" ? req.query.fleetId.trim()
            : "";
      if (!fleetId) return res.status(400).json({ error: "fleetId_required", code: "fleetId_required" });
      const fleet = getFleetDb().getFleet(fleetId);
      if (!fleet) return res.status(404).json({ error: "fleet not found", code: "fleet_not_found" });
      if (!req.user?.email) return res.status(401).json({ error: "未登录", code: "unauthenticated" });
      if (fleet.ownerEmail !== req.user.email) {
        return res.status(403).json({ error: "只有团队主人才能管理共享授权", code: "not_owner" });
      }
      const secret = String(process.env.FD_MEMORY_GATEWAY_SECRET || "");
      if (!secret) return res.status(503).json({ error: "团队共享未配置", code: "memory_unavailable" });
      const token = await mintMemberToken(cfg, { packId: fleet.id, memberId: "shared", ownerEmail: fleet.ownerEmail });
      if (!token) return res.status(503).json({ error: "记忆令牌不可用", code: "memory_unavailable" });
      const assertion = fleetOwnerAssertion(fleetId, fleet.ownerEmail, secret);
      return await run({ cfg, fleet, token, assertion });
    } catch (err) {
      return res.status(503).json({ error: String(err?.message ?? err), code: "team_share_failed" });
    }
  }

  async function teamUpstream(res, url, init) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const r = await fetch(url, { ...init, signal: controller.signal });
      const doc = await r.json().catch(() => ({}));
      return res.status(r.ok ? 200 : r.status).json(doc);
    } finally {
      clearTimeout(timer);
    }
  }

  app.post("/api/memory/team-grant", (req, res) =>
    withTeamOwner(req, res, ({ cfg, token, assertion }) => {
      const reader = typeof req.body?.reader === "string" ? req.body.reader.trim() : "";
      // Reader roots are `d-<fleetId>` (team) or `u-<email>` (person); never a
      // member's private partition (`d--<fleet>-<member>` is not a root key).
      if (!/^[du]-[^\s]{1,190}$/.test(reader)) {
        return res.status(400).json({ error: "reader_required", code: "reader_required" });
      }
      return teamUpstream(res, `${cfg.url}/memory/shared/grant`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          reader,
          partition: "shared",
          assertion,
          revoke: req.body?.revoke === true,
          note: typeof req.body?.note === "string" ? req.body.note : "",
        }),
      });
    }),
  );

  app.get("/api/memory/team-grants", (req, res) =>
    withTeamOwner(req, res, ({ cfg, token, assertion }) => {
      const u = new URL(`${cfg.url}/memory/shared/grants`);
      u.searchParams.set("assertion", assertion);
      return teamUpstream(res, u, { headers: { authorization: `Bearer ${token}` } });
    }),
  );

  app.get("/api/memory/team-reads", (req, res) =>
    withTeamOwner(req, res, ({ cfg, token, assertion }) => {
      const u = new URL(`${cfg.url}/memory/shared/reads`);
      u.searchParams.set("assertion", assertion);
      u.searchParams.set("limit", String(intParam(req.query?.limit, 100, 1, 500)));
      return teamUpstream(res, u, { headers: { authorization: `Bearer ${token}` } });
    }),
  );
}
