// ── Bitmap fonts for declarative captions ────────────────────────────────────
//
// A project may reference font resources (`fonts: { body: "assets/fonts/x.font.json" }`).
// Font files are tiny JSON bitmaps so rendering stays deterministic and
// dependency-free (no system font lookup, no browser):
//
//   { "schema": "video-generation/bitmap-font/v1", "height": 7,
//     "glyphs": { "A": ["01110", "10001", ...] } }
//
// Rows accept `0`/`1`, `.`/`#`, or spaces/`#`. When a caption omits `font`,
// the built-in 5x7 ASCII font is used; a character missing from a custom font
// falls back to that font's `?` glyph (then the built-in `?`).

export const FONT_SCHEMA = "video-generation/bitmap-font/v1";

// 5 columns × 7 rows per glyph, one compact entry each.
const BUILTIN_GLYPH_ROWS = {
  " ": "00000/00000/00000/00000/00000/00000/00000",
  "0": "01110/10001/10011/10101/11001/10001/01110",
  "1": "00100/01100/00100/00100/00100/00100/01110",
  "2": "01110/10001/00001/00010/00100/01000/11111",
  "3": "11110/00001/00001/01110/00001/00001/11110",
  "4": "00010/00110/01010/10010/11111/00010/00010",
  "5": "11111/10000/11110/00001/00001/10001/01110",
  "6": "00110/01000/10000/11110/10001/10001/01110",
  "7": "11111/00001/00010/00100/01000/01000/01000",
  "8": "01110/10001/10001/01110/10001/10001/01110",
  "9": "01110/10001/10001/01111/00001/00010/01100",
  A: "01110/10001/10001/11111/10001/10001/10001",
  B: "11110/10001/10001/11110/10001/10001/11110",
  C: "01110/10001/10000/10000/10000/10001/01110",
  D: "11100/10010/10001/10001/10001/10010/11100",
  E: "11111/10000/10000/11110/10000/10000/11111",
  F: "11111/10000/10000/11110/10000/10000/10000",
  G: "01110/10001/10000/10111/10001/10001/01111",
  H: "10001/10001/10001/11111/10001/10001/10001",
  I: "01110/00100/00100/00100/00100/00100/01110",
  J: "00111/00010/00010/00010/00010/10010/01100",
  K: "10001/10010/10100/11000/10100/10010/10001",
  L: "10000/10000/10000/10000/10000/10000/11111",
  M: "10001/11011/10101/10101/10001/10001/10001",
  N: "10001/11001/10101/10011/10001/10001/10001",
  O: "01110/10001/10001/10001/10001/10001/01110",
  P: "11110/10001/10001/11110/10000/10000/10000",
  Q: "01110/10001/10001/10001/10101/10010/01101",
  R: "11110/10001/10001/11110/10100/10010/10001",
  S: "01111/10000/10000/01110/00001/00001/11110",
  T: "11111/00100/00100/00100/00100/00100/00100",
  U: "10001/10001/10001/10001/10001/10001/01110",
  V: "10001/10001/10001/10001/10001/01010/00100",
  W: "10001/10001/10001/10101/10101/10101/01010",
  X: "10001/10001/01010/00100/01010/10001/10001",
  Y: "10001/10001/01010/00100/00100/00100/00100",
  Z: "11111/00001/00010/00100/01000/10000/11111",
  a: "00000/00000/01110/00001/01111/10001/01111",
  b: "10000/10000/10110/11001/10001/10001/11110",
  c: "00000/00000/01110/10000/10000/10001/01110",
  d: "00001/00001/01101/10011/10001/10001/01111",
  e: "00000/00000/01110/10001/11111/10000/01110",
  f: "00110/01001/01000/11100/01000/01000/01000",
  g: "00000/01111/10001/10001/01111/00001/01110",
  h: "10000/10000/10110/11001/10001/10001/10001",
  i: "00100/00000/01100/00100/00100/00100/01110",
  j: "00010/00000/00110/00010/00010/10010/01100",
  k: "10000/10000/10010/10100/11000/10100/10010",
  l: "01100/00100/00100/00100/00100/00100/01110",
  m: "00000/00000/11010/10101/10101/10101/10101",
  n: "00000/00000/10110/11001/10001/10001/10001",
  o: "00000/00000/01110/10001/10001/10001/01110",
  p: "00000/11110/10001/10001/11110/10000/10000",
  q: "00000/01101/10011/10001/01111/00001/00001",
  r: "00000/00000/10110/11001/10000/10000/10000",
  s: "00000/00000/01111/10000/01110/00001/11110",
  t: "01000/01000/11100/01000/01000/01001/00110",
  u: "00000/00000/10001/10001/10001/10011/01101",
  v: "00000/00000/10001/10001/10001/01010/00100",
  w: "00000/00000/10001/10001/10101/10101/01010",
  x: "00000/00000/10001/01010/00100/01010/10001",
  y: "00000/10001/10001/10001/01111/00001/01110",
  z: "00000/00000/11111/00010/00100/01000/11111",
  ".": "00000/00000/00000/00000/00000/00110/00110",
  ",": "00000/00000/00000/00000/00110/00110/00100",
  "!": "00100/00100/00100/00100/00100/00000/00100",
  "?": "01110/10001/00001/00010/00100/00000/00100",
  ":": "00000/00110/00110/00000/00110/00110/00000",
  ";": "00000/00110/00110/00000/00110/00100/01000",
  "-": "00000/00000/00000/11111/00000/00000/00000",
  "+": "00000/00100/00100/11111/00100/00100/00000",
  "'": "00100/00100/00000/00000/00000/00000/00000",
  '"': "01010/01010/00000/00000/00000/00000/00000",
  "(": "00010/00100/01000/01000/01000/00100/00010",
  ")": "01000/00100/00010/00010/00010/00100/01000",
  "/": "00001/00010/00010/00100/01000/01000/10000",
  _: "00000/00000/00000/00000/00000/00000/11111",
  "=": "00000/00000/11111/00000/11111/00000/00000",
  "#": "01010/11111/01010/01010/11111/01010/00000",
  "%": "11011/11011/00010/00100/01000/11011/11011",
  "&": "01100/10010/10100/01000/10101/10010/01101",
  "*": "00000/00100/10101/01110/10101/00100/00000",
  "@": "01110/10001/10111/10101/10111/10000/01110",
};

const BIT_ON = (ch) => ch === "1" || ch === "#";

function normalizeRows(rows, { height, label }) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`glyph ${JSON.stringify(label)} must be a non-empty array of row strings`);
  }
  const width = String(rows[0]).length;
  if (width === 0) throw new Error(`glyph ${JSON.stringify(label)} has empty rows`);
  const normalized = [];
  for (let r = 0; r < rows.length; r += 1) {
    const row = String(rows[r] ?? "");
    if (row.length !== width) {
      throw new Error(`glyph ${JSON.stringify(label)} row ${r} has width ${row.length}, expected ${width}`);
    }
    normalized.push(Uint8Array.from([...row].map((ch) => (BIT_ON(ch) ? 1 : 0))));
  }
  while (normalized.length < height) normalized.push(new Uint8Array(width));
  return { width, height, rows: normalized.slice(0, height) };
}

function buildFont(name, height, glyphRowsById) {
  const glyphs = new Map();
  for (const [char, rows] of Object.entries(glyphRowsById)) {
    const chars = [...char];
    if (chars.length !== 1) throw new Error(`font glyph key must be a single character: ${JSON.stringify(char)}`);
    glyphs.set(char, normalizeRows(rows, { height, label: char }));
  }
  return { schema: FONT_SCHEMA, name, height, glyphs };
}

function parseCompactGlyphs(compact) {
  const out = {};
  for (const [char, spec] of Object.entries(compact)) out[char] = spec.split("/");
  return out;
}

export const DEFAULT_FONT = buildFont("builtin-5x7", 7, parseCompactGlyphs(BUILTIN_GLYPH_ROWS));

/** Parse a font resource declaration (already JSON-parsed) into a normalized font. */
export function normalizeFontDeclaration(value, label = "font") {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}: font file must contain a JSON object`);
  }
  if (value.schema !== undefined && value.schema !== FONT_SCHEMA) {
    throw new Error(`${label}: font schema must be "${FONT_SCHEMA}"`);
  }
  if (!value.glyphs || typeof value.glyphs !== "object" || Array.isArray(value.glyphs)) {
    throw new Error(`${label}: font file must declare a "glyphs" object`);
  }
  const rawGlyphs = {};
  let maxHeight = 0;
  for (const [char, rows] of Object.entries(value.glyphs)) {
    if (!Array.isArray(rows)) throw new Error(`${label}: glyph ${JSON.stringify(char)} must be an array of rows`);
    if (rows.length > maxHeight) maxHeight = rows.length;
    rawGlyphs[char] = rows;
  }
  const height = value.height === undefined ? maxHeight : Number(value.height);
  if (!Number.isInteger(height) || height < 1 || height > 64) {
    throw new Error(`${label}: font height must be an integer between 1 and 64`);
  }
  if (maxHeight > height) {
    throw new Error(`${label}: glyph has ${maxHeight} rows but font height is ${height}`);
  }
  return buildFont(value.name ?? label, height, rawGlyphs);
}

/**
 * Rasterize text directly onto an RGB (3 channels) or RGBA (4 channels) canvas.
 * Caption pixels are opaque; layers blend before captions are drawn.
 */
export function drawText(target, channels, width, height, text, options) {
  const { x, y, scale = 1, color = [255, 255, 255], font = DEFAULT_FONT } = options;
  const [r, g, b] = color;
  const pixelSize = Math.max(1, Math.floor(scale));
  const lineHeight = font.height + 2;
  let cursorY = Math.trunc(y);
  for (const lineText of String(text).split("\n")) {
    let cursorX = Math.trunc(x);
    for (const char of lineText) {
      const glyph = font.glyphs.get(char) ?? font.glyphs.get("?") ?? DEFAULT_FONT.glyphs.get("?");
      const glyphRows = glyph.rows;
      for (let gy = 0; gy < glyphRows.length; gy += 1) {
        const row = glyphRows[gy];
        for (let gx = 0; gx < row.length; gx += 1) {
          if (!row[gx]) continue;
          const baseX = cursorX + gx * pixelSize;
          const baseY = cursorY + gy * pixelSize;
          for (let dy = 0; dy < pixelSize; dy += 1) {
            const py = baseY + dy;
            if (py < 0 || py >= height) continue;
            for (let dx = 0; dx < pixelSize; dx += 1) {
              const px = baseX + dx;
              if (px < 0 || px >= width) continue;
              const at = (py * width + px) * channels;
              target[at] = r;
              target[at + 1] = g;
              target[at + 2] = b;
              if (channels === 4) target[at + 3] = 255;
            }
          }
        }
      }
      cursorX += (glyph.width + 1) * pixelSize;
    }
    cursorY += lineHeight * pixelSize;
  }
}