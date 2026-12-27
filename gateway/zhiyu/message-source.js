// ── Cross-channel message source identity (us-zhiyu-message-dedup) ───────────
//
// A room can be reached from several ingress lanes at once: the IM bridge
// (one or more platforms) and the website embed window. The SAME source
// message may be delivered through more than one lane (for example an IM
// platform callback relayed both by the bridge and by a site integration).
//
// Two facts travel with every human message so the room stream stays one copy:
//   - `sourceMessageId`: room-scoped identity of the SOURCE message, shared by
//     every lane that saw it. The store keeps one row per (room, source id).
//   - `source.channel`: the lane that actually carried the message
//     (`im:<platform>`, `embed`, `link`), stamped into `meta.source.channel`
//     so a reader can tell where a message really came from.

export const SOURCE_MESSAGE_ID_MAX = 200;
export const SOURCE_CHANNEL_MAX = 60;

export function normalizeSourceMessageId(raw) {
  const s = String(raw ?? "").trim();
  return s ? s.slice(0, SOURCE_MESSAGE_ID_MAX) : null;
}

// Lanes and upstream integrations name the platform message id differently:
// adapters say `platformMessageId`, connectors say `externalId`, relays say
// `sourceMessageId`. They are one identity — accept the aliases so the same
// message dedupes across lanes without the caller renaming its field.
export function sourceMessageIdFromBody(body) {
  if (!body || typeof body !== "object") return null;
  return normalizeSourceMessageId(
    body.sourceMessageId ?? body.platformMessageId ?? body.externalMessageId ?? null,
  );
}

export function normalizeSourceChannel(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  return s ? s.slice(0, SOURCE_CHANNEL_MAX) : "";
}

export function imSourceChannel(platform) {
  const p = normalizeSourceChannel(platform);
  return p ? `im:${p}` : "im";
}

export function sourceMeta(channel, sourceMessageId = null, extra = {}) {
  const out = { channel: normalizeSourceChannel(channel) || "unknown" };
  if (sourceMessageId) out.messageId = sourceMessageId;
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null && v !== "") out[k] = v;
  }
  return out;
}