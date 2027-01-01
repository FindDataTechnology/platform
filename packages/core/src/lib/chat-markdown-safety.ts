// Pure safety rules behind the chat Markdown renderer. They live here, outside
// the React component, so node --test can exercise them without a DOM.

// A ```echarts fence renders as a chart only when its body is a JSON object.
// An unclosed fence (still streaming) is unparseable, and an array / null /
// scalar is not an option — both fall back to the ordinary code block.
export function parseChartOption(code: string): object | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(code);
  } catch {
    return null;
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as object) : null;
}

// Identical to react-markdown's defaultUrlTransform: a scheme must be one of
// these to survive; anything else (javascript:, data:, vbscript:, ...) becomes
// "". A URL with no scheme, or with `/`, `?`, `#` before its first colon, is
// relative and passes through.
const SAFE_PROTOCOL = /^(https?|ircs?|mailto|xmpp)$/i;

export function safeHref(value: string): string {
  const url = String(value ?? "");
  const colon = url.indexOf(":");
  const slash = url.indexOf("/");
  const question = url.indexOf("?");
  const hash = url.indexOf("#");
  const relative =
    colon === -1 ||
    (slash !== -1 && colon > slash) ||
    (question !== -1 && colon > question) ||
    (hash !== -1 && colon > hash);
  return relative || SAFE_PROTOCOL.test(url.slice(0, colon)) ? url : "";
}
