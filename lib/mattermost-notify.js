// ── Mattermost notification channel (wire-mattermost-notify 1.1) ────────────
//
// Why this exists: the human-facing notice lane must land in IM, not in the
// owner's mailbox — the user's repeated instruction (「邮箱不要发到我的邮箱，
// 发到 im 的 mattermost 里」). The cluster already injects MATTERMOST_WEBHOOK_URL
// (secret `mattermost-alert-webhook-infra`, fd-infra-deploy platform.yaml), so
// the path is an incoming-webhook POST; there is nothing to build.
//
// The seam is broadcast-pull's `channels.im({ to, text })`. A channel answers
// `{ sent: true }` only after a real 2xx POST, and `{ sent: false, code }`
// otherwise. It NEVER throws: a channel failure is one recipient's result, the
// inbox row is already durable, and the pull cycle must not abort on it.
//
// Vocabulary is shared with scripts/lib/harness-delivery-matrix.mjs::postAlert
// (`no_webhook` / `http_error` / `network_error`) so an operator reads the same
// words on both alert paths. "No webhook configured" is reported as such — the
// rig never claims it warned.
//
// Delivery policy (same change): IM first. When a webhook is configured email
// defaults OFF; `NOTIFY_EMAIL=off` stops it unconditionally and `=on` turns it
// back on. A deployment WITHOUT a webhook keeps email as its only external
// channel. The switch is read per delivery, so flipping it needs no restart.

const OFF = new Set(["off", "false", "0", "no", "disabled"]);
const ON = new Set(["on", "true", "1", "yes", "enabled"]);

/**
 * Read the Mattermost settings. Unconfigured is a normal state — the inbox
 * still gets the notice, and the channel says `no_webhook` rather than lying.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {{configured: boolean, webhookUrl: string, channel: string}}
 */
export function mattermostConfigFromEnv(env = process.env) {
  const webhookUrl = String(env?.MATTERMOST_WEBHOOK_URL ?? "").trim();
  const channel = String(env?.MATTERMOST_DEFAULT_CHANNEL ?? "").trim();
  return { configured: webhookUrl.length > 0, webhookUrl, channel };
}

/**
 * Should the email channel deliver?
 *
 * Explicit NOTIFY_EMAIL wins. Unset means "IM first": email is the fallback
 * only when no Mattermost webhook exists, so a deployment that can reach IM
 * never double-sends into someone's mailbox.
 *
 * @param {Record<string, string|undefined>} [env]
 * @param {{imConfigured?: boolean}} [opts]
 */
export function emailDeliveryEnabled(env = process.env, { imConfigured } = {}) {
  const raw = String(env?.NOTIFY_EMAIL ?? "").trim().toLowerCase();
  if (OFF.has(raw)) return false;
  if (ON.has(raw)) return true;
  const hasIm = imConfigured ?? mattermostConfigFromEnv(env).configured;
  return !hasIm;
}

/**
 * Pure: the incoming-webhook JSON body. `channel` is omitted when empty so the
 * webhook's own default channel applies (that is what "default channel" means;
 * sending `channel:""` would be asking Mattermost to resolve an empty name).
 *
 * @param {{text?: string, channel?: string}} [input]
 */
export function buildMattermostPayload({ text, channel } = {}) {
  const body = String(text ?? "").trim();
  const ch = String(channel ?? "").trim();
  return ch ? { text: body, channel: ch } : { text: body };
}

/**
 * Build the `channels.im` implementation.
 *
 * `env` may be an object or a function — the latter keeps settings live for a
 * long-lived server (same reason broadcast-pull's `gatewayBase` is a function).
 *
 * @param {object} [deps]
 * @param {Record<string,string|undefined>|(() => Record<string,string|undefined>)} [deps.env]
 * @param {typeof fetch} [deps.fetchImpl]   test seam
 * @param {number} [deps.timeoutMs]         0 disables the timeout
 * @returns {(input: {to?: string, text?: string}) => Promise<object>}
 */
export function createMattermostChannel({ env = () => process.env, fetchImpl, timeoutMs = 5_000 } = {}) {
  const readEnv = typeof env === "function" ? env : () => env;
  return async function mattermostChannel({ text } = {}) { // eslint-disable-line no-unused-vars -- `to` is the channels contract's addressing arg; Mattermost routes by webhook channel
    const { configured, webhookUrl, channel } = mattermostConfigFromEnv(readEnv());
    if (!configured) return { sent: false, skipped: true, code: "no_webhook" };

    const payload = buildMattermostPayload({ text, channel });
    // An empty post is a webhook 400 at best; refusing here keeps the reason
    // legible and costs no network round-trip.
    if (!payload.text) return { sent: false, skipped: true, code: "empty_text" };

    const fetchFn = fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== "function") return { sent: false, code: "no_fetch" };

    const signal =
      timeoutMs > 0 && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
    try {
      const res = await fetchFn(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      });
      if (!res?.ok) {
        // Read a bounded slice of the body: Mattermost answers the reason
        // ("channel not found", "invalid payload") and that is the whole value
        // of the error. Someone else's HTML error page must not flood the log.
        const detail = typeof res?.text === "function" ? await res.text().catch(() => "") : "";
        return { sent: false, code: "http_error", status: res?.status ?? 0, detail: String(detail ?? "").slice(0, 200) };
      }
      return { sent: true, code: "delivered", channel: channel || null };
    } catch (err) {
      // Unreachable host, DNS, timeout abort — one vocabulary, never a throw.
      return { sent: false, code: "network_error", detail: err?.message ?? String(err) };
    }
  };
}
