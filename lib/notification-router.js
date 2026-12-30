// Notification routing: resolve channels from the most specific declaration.
// Priority (highest first): explicit recipient binding → pack manifest →
// role profile → preset profile → global default.
//
// Profiles and preset defaults are data, not code: callers pass the preset's
// notification config, and Pack/role declarations come from their manifests.

const DEFAULT_CHANNELS = ["inbox", "websocket"];

export const NOTIFICATION_PROFILES = {
  standard: ["inbox", "websocket"],
  curator: ["inbox", "email"],
  operator: ["inbox", "webhook"],
  silent: ["inbox"],
  realtime: ["inbox", "websocket", "sse"],
};

export const PRESET_NOTIFICATION = {
  "agent-work": {profile: "standard", channels: ["inbox", "websocket"]},
  "knowledge-curation": {profile: "curator", channels: ["inbox", "email"]},
  "episodic-trace": {profile: "realtime", channels: ["inbox", "websocket", "sse"]},
  "graph-rag": {profile: "operator", channels: ["inbox", "webhook"]},
  "vector-only": {profile: "silent", channels: ["inbox"]},
  "monitor-alerts": {profile: "operator", channels: ["inbox", "email", "webhook", "im", "zhiyu"]},
};

/**
 * @param {object} context
 * @param {string} [context.presetId]
 * @param {string} [context.roleProfile]       resolved role's notificationProfile
 * @param {string[]} [context.packChannels]    pack manifest notification.channels
 * @param {string} [context.packProfile]       pack manifest notification.defaultProfile
 * @param {string[]} [context.recipientChannels] channels the explicit recipient bound
 * @returns {{channels: string[], source: string, profile: string|null}}
 */
export function resolveChannels(context = {}) {
  const recipient = normalize(context.recipientChannels);
  if (recipient.length) return {channels: recipient, source: "recipient", profile: null};

  const pack = normalize(context.packChannels);
  if (pack.length) return {channels: pack, source: "pack", profile: context.packProfile ?? null};

  const roleProfile = context.roleProfile;
  if (roleProfile && NOTIFICATION_PROFILES[roleProfile]) {
    return {channels: NOTIFICATION_PROFILES[roleProfile], source: "role", profile: roleProfile};
  }

  const preset = PRESET_NOTIFICATION[context.presetId ?? ""];
  if (preset) return {channels: preset.channels, source: "preset", profile: preset.profile};

  return {channels: DEFAULT_CHANNELS, source: "default", profile: "standard"};
}

function normalize(list) {
  return Array.isArray(list) ? list.map(String).map((s) => s.trim()).filter(Boolean) : [];
}

/**
 * Deduplicate a merged channel list while keeping first-seen order. Batch
 * window behaviour is the channel's own concern, so routing only decides WHERE.
 * @param {string[]} lists
 */
export function mergeChannelLists(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const channel of normalize(list)) {
      if (seen.has(channel)) continue;
      seen.add(channel);
      out.push(channel);
    }
  }
  return out;
}
