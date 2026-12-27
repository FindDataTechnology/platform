// ── Line-aware JSON declaration parser ───────────────────────────────────────
//
// Declarative video projects are JSON files, and acceptance A2 requires missing
// resources to be reported at the exact declaration line. JSON.parse discards
// locations, so this module keeps a tiny recursive-descent parser that returns
// the same values as JSON.parse plus a JSON-Pointer -> 1-based line map for
// every object property key and array element.
//
//   const { value, lines } = parseJsonWithLines(source, { file: "project.json" });
//   lineForPointer(lines, "/scenes/0/captions/1/font") // => 27

export class DeclarationSyntaxError extends Error {
  constructor(message, { file = "<project>", line = 1, column = 1 } = {}) {
    super(`${file}:${line}:${column}: ${message}`);
    this.name = "DeclarationSyntaxError";
    this.code = "DECLARATION_SYNTAX";
    this.file = file;
    this.line = line;
    this.column = column;
  }
}

const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);
const NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/;

export function escapeJsonPointerSegment(segment) {
  return String(segment).replace(/~/g, "~0").replace(/\//g, "~1");
}

export function jsonPointer(parts) {
  return parts.map((part) => `/${escapeJsonPointerSegment(part)}`).join("");
}

export function lineForPointer(lines, pointer) {
  let current = pointer;
  while (true) {
    if (lines.has(current)) return lines.get(current);
    if (current === "" || current === "/") return lines.get("") ?? 1;
    const cut = current.lastIndexOf("/");
    if (cut <= 0) {
      if (lines.has("")) return lines.get("");
      return 1;
    }
    current = current.slice(0, cut);
  }
}

export function parseJsonWithLines(source, options = {}) {
  const file = options.file ?? "<project>";
  const text = String(source);
  const length = text.length;
  const lines = new Map();
  let index = 0;
  let line = 1;
  let column = 1;

  const syntax = (message) => {
    throw new DeclarationSyntaxError(message, { file, line, column });
  };

  const advance = () => {
    const ch = text[index];
    index += 1;
    if (ch === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
    return ch;
  };

  const skipWhitespace = () => {
    while (index < length && WHITESPACE.has(text[index])) advance();
  };

  const parseString = () => {
    if (text[index] !== '"') syntax("expected a string");
    const start = index;
    advance();
    let closed = false;
    while (index < length) {
      const ch = text[index];
      if (ch === "\\") {
        advance();
        if (index >= length) syntax("unterminated string escape");
        if (text[index] === "\n" || text[index] === "\r") syntax("invalid newline in escape");
        advance();
        continue;
      }
      if (ch === '"') {
        advance();
        closed = true;
        break;
      }
      if (ch === "\n" || ch === "\r") syntax("unterminated string");
      advance();
    }
    if (!closed) syntax("unterminated string");
    const raw = text.slice(start, index);
    try {
      return JSON.parse(raw);
    } catch (error) {
      syntax(`invalid string literal: ${error?.message ?? error}`);
    }
  };

  const parseNumber = () => {
    const match = NUMBER_RE.exec(text.slice(index));
    if (!match) syntax("invalid number");
    const raw = match[0];
    for (let k = 0; k < raw.length; k += 1) advance();
    return Number(raw);
  };

  const parseArray = (path, valueLine) => {
    lines.set(path, valueLine);
    advance(); // [
    const out = [];
    skipWhitespace();
    if (text[index] === "]") {
      advance();
      return out;
    }
    let itemIndex = 0;
    while (true) {
      skipWhitespace();
      if (index >= length) syntax("unterminated array");
      const itemPath = `${path}/${itemIndex}`;
      lines.set(itemPath, line);
      out.push(parseValue(itemPath));
      itemIndex += 1;
      skipWhitespace();
      if (text[index] === ",") {
        advance();
        continue;
      }
      if (text[index] === "]") {
        advance();
        return out;
      }
      syntax("expected ',' or ']' in array");
    }
  };

  const parseObject = (path, valueLine) => {
    lines.set(path, valueLine);
    advance(); // {
    const out = {};
    skipWhitespace();
    if (text[index] === "}") {
      advance();
      return out;
    }
    while (true) {
      skipWhitespace();
      if (index >= length) syntax("unterminated object");
      if (text[index] !== '"') syntax("expected an object key string");
      const keyLine = line;
      const key = parseString();
      const childPath = `${path}/${escapeJsonPointerSegment(key)}`;
      lines.set(childPath, keyLine);
      skipWhitespace();
      if (text[index] !== ":") syntax("expected ':' after object key");
      advance();
      out[key] = parseValue(childPath);
      skipWhitespace();
      if (text[index] === ",") {
        advance();
        continue;
      }
      if (text[index] === "}") {
        advance();
        return out;
      }
      syntax("expected ',' or '}' in object");
    }
  };

  const parseValue = (path) => {
    skipWhitespace();
    const valueLine = line;
    const ch = text[index];
    if (ch === "{") return parseObject(path, valueLine);
    if (ch === "[") return parseArray(path, valueLine);
    if (ch === '"') return parseString();
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
    if (text.startsWith("true", index)) {
      for (let k = 0; k < 4; k += 1) advance();
      return true;
    }
    if (text.startsWith("false", index)) {
      for (let k = 0; k < 5; k += 1) advance();
      return false;
    }
    if (text.startsWith("null", index)) {
      for (let k = 0; k < 4; k += 1) advance();
      return null;
    }
    syntax(ch === undefined ? "unexpected end of input" : `unexpected token ${JSON.stringify(ch)}`);
  };

  lines.set("", 1);
  const value = parseValue("");
  skipWhitespace();
  if (index < length) syntax("unexpected trailing content after JSON value");
  return { value, lines };
}