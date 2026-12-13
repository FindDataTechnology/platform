// ── Shared web fetch + HTML-to-text (leaf module) ────────────────────────────
//
// Single source of truth for outbound page fetching so the SSRF guard, proxy
// handling, and extraction can never drift between consumers. Users today:
// documents.js (URL ingestion for RAG) and websearch-mcp.js (web_read tool).
// Dependency-free on purpose — imported by both the server process and the
// websearch stdio MCP child.

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export const MAX_FETCH_BYTES = 2_000_000;
export const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// Resolve the HTTP(S) proxy to use for outbound fetches. Node's global fetch
// does not honor http_proxy/https_proxy env vars, so this is consumed
// explicitly below. https_proxy is preferred over http_proxy.
export function proxyForUrl() {
  return (
    process.env.https_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.http_proxy ||
    process.env.HTTP_PROXY ||
    ""
  );
}

// Literal-host check: loopback/private/.local names and IPv4 literals.
// Names that merely *resolve* to a private address are handled by
// assertPublicAddress, which looks at every A/AAAA record.
export function isPrivateHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;

  const parts = host.split(".").map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true; // link-local / metadata
  }
  return false;
}

// True for loopback/private/link-local/reserved IPv4 and IPv6 addresses,
// including IPv4-mapped IPv6 forms. Unknown input is treated as unsafe.
export function isPrivateAddress(address) {
  const ip = String(address).toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const family = isIP(ip);
  if (family === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // link-local / metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (family !== 6) return true;

  if (ip === "::" || ip === "::1") return true;
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
  const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }

  const first = parseInt(ip.split(":")[0] || "0", 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  return false;
}

// Resolve every A/AAAA record for a host and refuse if ANY is private — a
// single public record must not launder a private sibling. Runs before every
// request hop, including each redirect target.
// shortcut: TOCTOU between lookup and connect; upgrade to a pinned-IP
// transport if attacker-controlled DNS becomes a real threat.
export async function assertPublicAddress(hostname, lookup = dnsLookup) {
  const host = String(hostname).toLowerCase().replace(/^\[|\]$/g, "");
  if (isPrivateHost(host) || (isIP(host) && isPrivateAddress(host))) {
    throw new Error("Fetching private or local network hosts is not allowed");
  }
  if (isIP(host)) return;

  let records;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(`URL fetch failed: DNS lookup failed: ${err.message}`);
  }
  if (!records.length) throw new Error("URL fetch failed: DNS lookup returned no addresses");
  for (const { address } of records) {
    if (isPrivateAddress(address)) {
      throw new Error("Fetching private or local network hosts is not allowed");
    }
  }
}

// Strip scripts/styles then tags to plain text.
export function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

// Stream the body and stop at maxBytes instead of buffering the whole response.
async function readBodyBounded(res, maxBytes) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const take = Math.min(value.byteLength, maxBytes - total);
    if (take > 0) chunks.push(value.subarray(0, take));
    total += take;
    if (total >= maxBytes) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

// Fetch an http(s) URL and return its readable text. Refuses non-http(s)
// schemes and private/local hosts (SSRF) — re-checking the resolved address on
// every redirect hop — honors the proxy env vars, follows redirects manually,
// and is bounded by timeout + byte cap.
export async function fetchUrlAsText(url, { timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_FETCH_BYTES } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid URL");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http(s) URLs are allowed");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const options = {
    signal: controller.signal,
    redirect: "manual",
    headers: { "User-Agent": "platform-documents/1.0" },
  };
  // Node's global fetch ignores http_proxy/https_proxy env vars, so when a
  // proxy is configured route through it via undici's ProxyAgent dispatcher.
  const proxyUrl = proxyForUrl();
  let undici;
  if (proxyUrl) {
    undici = await import("undici");
    options.dispatcher = new undici.ProxyAgent(proxyUrl);
  }

  const doFetch = async (target) => {
    try {
      return proxyUrl ? await undici.fetch(target, options) : await fetch(target, options);
    } catch (err) {
      throw new Error(`URL fetch failed: ${err.message}`);
    }
  };

  try {
    let target = parsed;
    let res;
    for (let hop = 0; ; hop++) {
      await assertPublicAddress(target.hostname);
      res = await doFetch(target.toString());

      const location = REDIRECT_STATUSES.has(res.status) ? res.headers.get("location") : null;
      if (!location) break;
      if (hop >= MAX_REDIRECTS) throw new Error("URL fetch failed: too many redirects");
      if (res.body) await res.body.cancel().catch(() => {});

      let next;
      try {
        next = new URL(location, target);
      } catch {
        throw new Error("URL fetch failed: invalid redirect URL");
      }
      if (!["http:", "https:"].includes(next.protocol)) {
        throw new Error("Only http(s) URLs are allowed");
      }
      target = next;
    }

    if (!res.ok) throw new Error(`URL fetch failed: HTTP ${res.status}`);
    return htmlToText(await readBodyBounded(res, maxBytes));
  } finally {
    clearTimeout(timeout);
  }
}
