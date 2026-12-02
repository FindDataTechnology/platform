// Sanctioned DaaS connector for the `daas` attested-computation runtime
// (openspec: knowledge-daas-attested).
//
// Execution stays a CLOSED surface: the page names an allowlisted indicator via
// `computation: daas.<indicator>` plus typed parameters; it cannot supply a URL,
// SQL, code, or an indicator outside the allowlist. The base URL + token come
// from operator config, never from the page. Shipping dark: absent config, the
// attest runtime keeps returning runtime_unavailable.

const TIMEOUT_MS = () => Math.max(1000, Number(process.env.KNOWLEDGE_DAAS_TIMEOUT_MS) || 10_000);
const PARAM_KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_PARAMS = 32;
const MAX_VALUE_LENGTH = 200;

export function daasAllowlist() {
  return (process.env.KNOWLEDGE_DAAS_ALLOWLIST || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function daasConfig() {
  const baseUrl = (process.env.KNOWLEDGE_DAAS_URL || "").trim().replace(/\/+$/, "");
  const token = (process.env.KNOWLEDGE_DAAS_TOKEN || "").trim();
  const allowlist = daasAllowlist();
  if (!baseUrl || !token || !allowlist.length) return null;
  return { baseUrl, token, allowlist };
}

// Configured indicators are advertised as registry entries so the UI/lint can
// list them without touching the executor or the network.
export function daasComputations() {
  return daasAllowlist().map((indicator) => ({ id: `daas.${indicator}`, runtime: "daas" }));
}

export function validateDaasInputs(inputs) {
  const out = {};
  const entries = Object.entries(inputs || {});
  if (entries.length > MAX_PARAMS) throw new Error(`too many parameters (max ${MAX_PARAMS})`);
  for (const [key, value] of entries) {
    if (!PARAM_KEY.test(key)) throw new Error(`parameter name is not allowed: ${key}`);
    if (typeof value === "string") {
      if (value.length > MAX_VALUE_LENGTH) throw new Error(`parameter ${key} is too long`);
      out[key] = value;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
    } else if (typeof value === "boolean") {
      out[key] = value;
    } else {
      throw new Error(`parameter ${key} must be a string, number, or boolean`);
    }
  }
  return out;
}

// Fetch one sanctioned indicator. Always GET <configured base>/indicators/<id>
// with parameters as query values; the page never chooses the host or path.
export async function fetchDaasResult(indicator, params = {}) {
  const cfg = daasConfig();
  if (!cfg) throw new Error("daas connector is not configured");
  if (typeof indicator !== "string" || !cfg.allowlist.includes(indicator)) {
    throw new Error(`indicator not allowlisted: ${indicator}`);
  }
  const url = new URL(`${cfg.baseUrl}/indicators/${encodeURIComponent(indicator)}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS());
  let res;
  try {
    res = await fetch(url, {
      method: "GET",
      headers: { authorization: `Bearer ${cfg.token}`, accept: "application/json" },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`daas responded ${res.status}`);
  const body = await res.json().catch(() => null);
  if (!body || typeof body !== "object" || !("result" in body)) {
    throw new Error("daas response is not JSON with a `result` field");
  }
  return body.result;
}
