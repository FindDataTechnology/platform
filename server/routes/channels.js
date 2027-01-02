// Owner-scoped notification channels (notification-channel-binding, config side).
//
// A user binds a named channel — a (botId, chatKey) they own — into
// bot_channels with owner_email = their identity. The send side is
// bots.relaySendForOwner (reached via the exempt /api/bots/relay/owner prefix);
// these routes are the user-facing CRUD behind 壹座 settings / FACET「我的」.
//
// Identity: req.user.email (forward_auth / gateway) or req.ssoUser.email
// (optional SSO). No identity ⇒ 403. Ownerless operator channels never appear
// here and cannot be deleted through this route.

import express from "express";
import * as db from "../../db.js";

const ownerOf = (req) =>
  String(req.user?.email || req.ssoUser?.email || "").trim().toLowerCase();

export function registerChannelRoutes(ctx) {
  const { app } = ctx;

  app.get("/api/channels", (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(403).json({ error: "No identity" });
    return res.json({ channels: db.listChannelsByOwner(owner) });
  });

  app.post("/api/channels", express.json({ limit: "16kb" }), (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(403).json({ error: "No identity" });
    const { name, botId, chatKey } = req.body || {};
    if (!name || !botId || !chatKey) {
      return res.status(400).json({ error: "name, botId, chatKey are required" });
    }
    try {
      const ch = db.createChannel({ name: String(name), botId: String(botId), chatKey, ownerEmail: owner });
      return res.status(201).json(ch);
    } catch (e) {
      if (/UNIQUE|constraint/i.test(String(e?.message))) {
        return res.status(409).json({ error: "channel name already exists" });
      }
      return res.status(400).json({ error: String(e?.message || e).slice(0, 200) });
    }
  });

  app.delete("/api/channels/:name", (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(403).json({ error: "No identity" });
    const ch = db.getChannel(req.params.name);
    if (!ch) return res.status(404).json({ error: "not found" });
    if (String(ch.ownerEmail || "").toLowerCase() !== owner) {
      return res.status(403).json({ error: "not your channel" });
    }
    db.deleteChannel(req.params.name);
    return res.json({ ok: true });
  });
}
