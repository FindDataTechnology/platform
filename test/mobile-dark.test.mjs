// Section 10 of the mobile parity gate: dark mode on three clients.
//
// What is actually being defended here:
//   • The token table is the ONLY source — app.css is generated from it. If
//     these two drift, the gate still passes on the numbers while the phone
//     renders something else.
//   • Dark must be readable by arithmetic (WCAG 4.5:1 body / 3:1 secondary),
//     not by opinion. Light must not get worse than the frozen baseline.
//   • Each red case below is a way dark mode silently dies: a missing flag
//     (media queries never evaluated), a hand-written `#fff` (one white card at
//     night), half a theme.json (WeChat-drawn tabBar falls back), a hex tabBar
//     (the bar stays white), a token edited in CSS only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MINIAPP_TOKENS,
  MINIAPP_HEX_ROLES,
  MINIAPP_CONTRAST_FLOOR,
  MINIAPP_LIGHT_BASELINE,
  auditContrast,
  contrastRatio,
  renderThemeCss,
  parseThemeBlock,
  hexRoleOfProperty,
} from "../scripts/miniapp-theme-tokens.mjs";
import { transformAppCss } from "../scripts/gen-miniapp-theme.mjs";
import {
  evaluateMobileDark,
  findHardcodedColors,
  findHardcodedHexInTs,
  parsePaletteMirror,
  parseNativePalette,
  NATIVE_CONTRAST_PAIRS,
  NATIVE_HEX_EXEMPT,
  MOBILE_DARK_SCHEMA,
  MOBILE_DARK_NATIVE_PALETTE_REL,
} from "../scripts/mobile-parity-gate.mjs";
import { evaluatePage, parseColorLuma, BACKDROP_FLOOR } from "../scripts/mobile-viewport-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

const APP_CSS_REL = "miniapp/src/app.css";
const CONFIG_REL = "miniapp/src/app.config.ts";
const THEME_REL = "miniapp/src/theme.json";
const WEB_CSS_REL = "web/src/styles/globals.css";
const WEB_HTML_REL = "web/index.html";
const CONTRAST_REL = "scripts/test-palette-contrast.mjs";
const PALETTE_REL = "app/src/components/palette.ts";
const APP_JSON_REL = "app/app.json";
const MIRROR_REL = "miniapp/src/lib/theme.ts";

/** The real pages, so "no hand-written colour" is a claim about shipping code. */
function inlineSources() {
  const out = [];
  const walk = (dir) => {
    for (const ent of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, ent.name);
      if (ent.isDirectory()) walk(rel);
      else if (/\.(tsx?|jsx?)$/.test(ent.name) && !/\.d\.ts$/.test(ent.name) && rel !== MIRROR_REL) {
        out.push({ file: rel, text: read(rel) });
      }
    }
  };
  walk("miniapp/src");
  return out;
}

/** 原生源码里所有可能取色的文件（调色板本身除外，它是唯一合法来源）。 */
function nativeSources() {
  const out = [];
  const walk = (dir) => {
    for (const ent of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, ent.name);
      if (ent.isDirectory()) walk(rel);
      else if (/\.(tsx?|jsx?)$/.test(ent.name) && !/\.d\.ts$/.test(ent.name) && rel !== PALETTE_REL) {
        out.push({ file: rel, text: read(rel) });
      }
    }
  };
  walk("app/src");
  return out;
}

/** The real files, so the happy path is the shipping state and not a fixture. */
function liveInputs(overrides = {}) {
  return {
    webCss: read(WEB_CSS_REL),
    webHtml: read(WEB_HTML_REL),
    webContrastScript: read(CONTRAST_REL),
    miniappCss: read(APP_CSS_REL),
    miniappThemeRaw: read(THEME_REL),
    miniappConfig: read(CONFIG_REL),
    miniappPalette: read(MIRROR_REL),
    miniappInlineSources: inlineSources(),
    nativePalette: read(PALETTE_REL),
    nativeAppJson: read(APP_JSON_REL),
    nativeSources: nativeSources(),
    ...overrides,
  };
}

test("颜色表：token 名唯一，两半都是合法 hex，角色映射不指向不存在的 token", () => {
  const names = MINIAPP_TOKENS.map((t) => t.token);
  assert.equal(new Set(names).size, names.length, "有重复的 token 名");
  const nameSet = new Set(names);
  for (const t of MINIAPP_TOKENS) {
    assert.match(t.light, /^#[0-9a-f]{6}$/i, `${t.token} 的浅色值不是 hex`);
    assert.match(t.dark, /^#[0-9a-f]{6}$/i, `${t.token} 的深色值不是 hex`);
    for (const ref of [t.bg, t.on]) {
      if (ref) assert.ok(nameSet.has(ref), `${t.token} 指向不存在的 ${ref}`);
    }
    // 文字与面必须真的翻一档；填充（白字压在上面的那种）两半可以同色，
    // 反相块（码块）显式标 constant 也表示有意。
    if ((t.tone === "body" || t.tone === "secondary" || t.tone === "surface") && !t.constant) {
      assert.notEqual(t.light.toLowerCase(), t.dark.toLowerCase(), `${t.token} 深浅两半是同一个颜色，翻成深色等于没翻`);
    }
    if (t.constant) assert.equal(t.tone, "body", `${t.token} 标了 constant 但不是文字层，constant 只该给反相块用`);
  }
  for (const [hex, roles] of Object.entries(MINIAPP_HEX_ROLES)) {
    assert.match(hex, /^#[0-9a-f]{3,6}$/i, `映射键不是 hex：${hex}`);
    for (const token of Object.values(roles)) {
      assert.ok(nameSet.has(token), `hex 映射 ${hex} 指向不存在的 ${token}`);
    }
  }
});

test("对比度：深色按档位达标，浅色不比冻结基线更差", () => {
  const dark = auditContrast("dark");
  assert.deepEqual(dark.failures, [], `深色对比度欠账：${JSON.stringify(dark.failures)}`);
  const light = auditContrast("light");
  assert.deepEqual(light.failures, [], `浅色比基线更差了：${JSON.stringify(light.failures)}`);
  // 基线本身记录的是已存在的欠账，逐条复算仍应得到同一个数字（防止基线被悄悄放宽）。
  for (const [key, ratio] of Object.entries(MINIAPP_LIGHT_BASELINE)) {
    const [token, on] = key.split("|");
    const row = light.rows.find((r) => r.token === token && r.on === on);
    assert.ok(row, `基线里的 ${key} 已经不在这张表里`);
    assert.equal(row.ratio, ratio, `基线 ${key} 被改动过（现值 ${row.ratio}）`);
  }
  // 正文/次要文字的下限必须真的是 AA 量级，不能被调松。
  assert.equal(MINIAPP_CONTRAST_FLOOR.body, 4.5);
  assert.equal(MINIAPP_CONTRAST_FLOOR.secondary, 3.0);
});

test("对比度算法本身：黑白 21:1，同色 1:1", () => {
  assert.equal(contrastRatio("#000000", "#ffffff"), 21);
  assert.equal(contrastRatio("#ffffff", "#ffffff"), 1);
  assert.ok(contrastRatio("#777777", "#ffffff") > 4 && contrastRatio("#777777", "#ffffff") < 4.6);
  // 属性族：color 是文字、background 是填充、其余算描边。
  assert.equal(hexRoleOfProperty("color"), "text");
  assert.equal(hexRoleOfProperty("background-color"), "fill");
  assert.equal(hexRoleOfProperty("border-left-color"), "edge");
});

test("app.css 的变量块与颜色表逐字一致（生成脚本幂等）", () => {
  const css = read(APP_CSS_REL);
  const once = transformAppCss(css);
  assert.deepEqual(once.unmapped, [], "app.css 里有表外的 hex");
  assert.equal(once.css, css, "app.css 与表不一致或不是生成脚本的产物（跑 node scripts/gen-miniapp-theme.mjs）");
  assert.equal(transformAppCss(once.css).css, once.css, "生成脚本不是幂等的");

  const block = parseThemeBlock(css);
  assert.equal(block.error, undefined, block.error);
  const want = parseThemeBlock(renderThemeCss());
  for (const [k, v] of Object.entries(want.light)) assert.equal(block.light[k], v, `浅色 ${k} 漂移`);
  for (const [k, v] of Object.entries(want.dark)) assert.equal(block.dark[k], v, `深色 ${k} 漂移`);
  assert.ok(Object.keys(block.dark).length >= 40, "深色变量块太小，像是被截断了");
});

test("app.css 正文不许写死颜色（一个 #fff 就是夜间的一块白）", () => {
  const stray = findHardcodedColors(read(APP_CSS_REL));
  assert.deepEqual(stray, [], `正文还有写死颜色：${stray.slice(0, 3).join(" | ")}`);
  // 反例：块注释里引用的 hex 不算（文件头就把色板抄了一遍）。
  const commented = "/* 纸面 #f3f4f6\n * 白卡 #ffffff */\n.a { color: var(--mp-ink); }";
  assert.deepEqual(findHardcodedColors(commented), []);
  assert.equal(findHardcodedColors(".a { color: #fff; }").length, 1);
});

test("happy path：真文件过（web 跟系统、小程序 darkmode+变量块、原生两套跟系统）", () => {
  const section = evaluateMobileDark(liveInputs());
  assert.equal(section.schema, MOBILE_DARK_SCHEMA);
  assert.deepEqual(section.problems, [], JSON.stringify(section.problems, null, 2));
  assert.equal(section.ok, true);
  assert.equal(section.web.state, "done");
  assert.equal(section.miniapp.state, "done");
  // 原生这一轮补上了：三端都不许再出现在缺口里。
  assert.equal(section.native.state, "done");
  assert.deepEqual(section.openGaps, []);
});

test("判红：小程序没开 darkmode（深色媒体查询在真机上根本不生效）", () => {
  // 只删真正的声明行——正文注释里也写着 `darkmode: true`，按第一个匹配删会删到注释。
  const cfg = read(CONFIG_REL).replace("\n  darkmode: true,", "");
  const section = evaluateMobileDark(liveInputs({ miniappConfig: cfg }));
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => /darkmode/.test(p)));
});

test("判红：tabBar 颜色写回 hex（微信自己画的底栏不会跟着变）", () => {
  const cfg = read(CONFIG_REL).replace('color: "@tabBarColor"', 'color: "#6b6b66"');
  const section = evaluateMobileDark(liveInputs({ miniappConfig: cfg }));
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => /tabBar/.test(p)), JSON.stringify(section.problems));
});

test("判红：theme.json 只有一半（缺键的那半退回微信默认色）", () => {
  const theme = JSON.parse(read(THEME_REL));
  delete theme.dark.tabBarBackgroundColor;
  const section = evaluateMobileDark(liveInputs({ miniappThemeRaw: JSON.stringify(theme) }));
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => /两半的键不一致/.test(p)));
});

test("判红：深色值只在 CSS 里被改了一处（表与产物漂移）", () => {
  const css = read(APP_CSS_REL).replace("--mp-paper: #14161a", "--mp-paper: #ffffff");
  const section = evaluateMobileDark(liveInputs({ miniappCss: css }));
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => /app.css 深色 --mp-paper/.test(p)), JSON.stringify(section.problems));
});

test("判红：有人在样式里又写了一个 #fff", () => {
  const css = `${read(APP_CSS_REL)}\n.legacy-card { background: #ffffff; }\n`;
  const section = evaluateMobileDark(liveInputs({ miniappCss: css }));
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => /写死颜色/.test(p)));
});

test("判红：深色变量块整块被删", () => {
  const css = read(APP_CSS_REL).replace(/@media \(prefers-color-scheme: dark\)[\s\S]*?@mp-theme-end/, "@mp-theme-end");
  const section = evaluateMobileDark(liveInputs({ miniappCss: css }));
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => /没有深色变量块|深色/.test(p)));
});

test("判红：web 不再声明 color-scheme（系统深色不被跟随）", () => {
  const css = read(WEB_CSS_REL).replace(/color-scheme:\s*light\s+dark;/g, "color-scheme: light;");
  const section = evaluateMobileDark(liveInputs({ webCss: css }));
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => /color-scheme/.test(p)));
});

test("判红：web 的 light-dark() 配对掉到十处以下", () => {
  const css = read(WEB_CSS_REL).replace(/light-dark\(/g, "LIGHTDARK(");
  const section = evaluateMobileDark(liveInputs({ webCss: css }));
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => /light-dark/.test(p)));
});

test("原生：两半同键同步、跟系统配色、app.json 允许跟随（真文件下即 done）", () => {
  const halves = parseNativePalette(read(PALETTE_REL));
  assert.ok(halves.light && halves.dark, "调色板必须真有浅/深两半");
  assert.deepEqual(Object.keys(halves.light).sort(), Object.keys(halves.dark).sort(), "两半的键不一致，缺键那半页面取到 undefined");
  assert.ok(Object.keys(halves.light).length >= 20, "token 太少，页面颜色不可能都从这里取");

  const section = evaluateMobileDark(liveInputs());
  assert.equal(section.native.state, "done", JSON.stringify(section.problems));
  assert.equal(section.native.tokens, Object.keys(halves.light).length);
  assert.equal(section.native.userInterfaceStyle, "automatic");
  assert.equal(section.native.staticPaletteImports, 0, "还有页面静态 import 调色板（颜色会被烤死在模块求值里）");
  assert.equal(section.native.hardcoded, 0, "还有页面写死颜色");
  assert.equal(section.native.contrastChecked, NATIVE_CONTRAST_PAIRS.length * 2, "深浅两套每一对都要算");
});

test("判红：原生深色与浅色是同一套值（声明了深色，但没真做）", () => {
  const src = read(PALETTE_REL);
  const lightBody = src.slice(src.indexOf("export const lightPalette"), src.indexOf("export const darkPalette"));
  const same = src.replace(
    /export const darkPalette[^=]*= \{[\s\S]*?\};/,
    `export const darkPalette: typeof lightPalette = {${lightBody.slice(lightBody.indexOf("{") + 1, lightBody.lastIndexOf("};"))}};`,
  );
  const section = evaluateMobileDark(liveInputs({ nativePalette: same }));
  assert.equal(section.ok, false);
  assert.ok(section.problems.some((p) => /完全相同/.test(p)), JSON.stringify(section.problems));
});

test("判红：原生没有 darkPalette 半套", () => {
  const src = read(PALETTE_REL);
  const noDark = src.replace(/export const darkPalette[^=]*= \{[\s\S]*?\};/, "");
  const section = evaluateMobileDark(liveInputs({ nativePalette: noDark }));
  assert.ok(section.problems.some((p) => /没有 darkPalette/.test(p)), JSON.stringify(section.problems));
  assert.equal(section.native.state, "partial");
});

test("判红：app.json 把 userInterfaceStyle 钉成 light（代码全对也永远白）", () => {
  const cfg = JSON.stringify({ expo: { userInterfaceStyle: "light" } });
  const section = evaluateMobileDark(liveInputs({ nativeAppJson: cfg }));
  assert.ok(section.problems.some((p) => /userInterfaceStyle/.test(p)), JSON.stringify(section.problems));
});

test("判红：原生页面又把调色板静态 import 回来（切系统不会重算）", () => {
  const section = evaluateMobileDark(
    liveInputs({
      nativeSources: [...nativeSources(), { file: "app/src/app/regressed.tsx", text: 'import { palette } from "@/components/palette";\n' }],
    }),
  );
  assert.ok(section.problems.some((p) => /静态 import palette/.test(p)), JSON.stringify(section.problems));
  assert.equal(section.native.staticPaletteImports, 1);
});

test("判红：原生页面里还写死一个 6 位 hex（深色下是一块亮斑）", () => {
  const section = evaluateMobileDark(
    liveInputs({
      nativeSources: [{ file: "app/src/app/spot.tsx", text: 'const s = { backgroundColor: "#FFFFFF" };\n' }],
    }),
  );
  assert.ok(section.problems.some((p) => /写死颜色/.test(p)), JSON.stringify(section.problems));
  assert.equal(section.native.hardcoded, 1);
});

test("第三方 vendor 源里的颜色不算原生写死（echarts 自己的主题）", () => {
  const prefix = NATIVE_HEX_EXEMPT[0];
  const section = evaluateMobileDark(
    liveInputs({ nativeSources: [{ file: `${prefix}vendor.ts`, text: 'const c = { color: "#5470C6" };\n' }] }),
  );
  assert.equal(section.native.hardcoded, 0, JSON.stringify(section.problems));
});

test("判红：原生深色正文不够亮（算得出来，不靠看）", () => {
  const src = read(PALETTE_REL).replace(/ink: "#E9E7E2"/, 'ink: "#3A3A38"');
  const section = evaluateMobileDark(liveInputs({ nativePalette: src }));
  assert.ok(section.problems.some((p) => /深色对比度不足：原生 ink/.test(p)), JSON.stringify(section.problems));

  const src2 = read(PALETTE_REL).replace(/onPrimary: "#0B1120"/, 'onPrimary: "#FFFFFF"');
  const section2 = evaluateMobileDark(liveInputs({ nativePalette: src2 }));
  assert.ok(section2.problems.some((p) => /onPrimary 在 primary/.test(p)), JSON.stringify(section2.problems));
});

test("原生调色板缺 useColorScheme 就不再跟随系统", () => {
  const src = read(PALETTE_REL).replace(/useColorScheme\(\)/g, '"light"');
  const section = evaluateMobileDark(liveInputs({ nativePalette: src }));
  assert.ok(section.problems.some((p) => /useColorScheme/.test(p)), JSON.stringify(section.problems));
});

test("运行期配色（内联 style / canvas）与颜色表逐项相同，且能订阅系统配色", () => {
  const mirror = parsePaletteMirror(read(MIRROR_REL));
  const table = new Map(MINIAPP_TOKENS.map((t) => [t.token, t]));
  assert.ok(Object.keys(mirror).length >= 20, "运行期配色太少，页面颜色不可能都从这里取");
  for (const [token, pair] of Object.entries(mirror)) {
    const row = table.get(token);
    assert.ok(row, `运行期配色用了表里没有的 token ${token}`);
    assert.equal(pair.light, row.light, `${token} 浅色与表不一致`);
    assert.equal(pair.dark, row.dark, `${token} 深色与表不一致`);
  }
  assert.match(read(MIRROR_REL), /export function watchScheme\s*\(/, "没有 watchScheme，切换系统配色时 canvas 不会重画");
  const res = evaluateMobileDark(liveInputs());
  assert.equal(res.miniapp.inlineHexes, 0, `页面里还有写死颜色：${res.problems.join(" | ")}`);
  assert.equal(res.miniapp.paletteTokens, Object.keys(mirror).length);
});

test("判红：运行期配色只改了深色、没同步到表", () => {
  const mirror = read(MIRROR_REL).replace('dark: "#1d2027"', 'dark: "#ffffff"');
  const res = evaluateMobileDark(liveInputs({ miniappPalette: mirror }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes("--mp-paper-4") && p.includes("深色")), res.problems.join(" | "));
});

test("判红：页面里又写了一行 color:\"#fff\"（深色下就是一块白）", () => {
  const res = evaluateMobileDark(
    liveInputs({ miniappInlineSources: [{ file: "miniapp/src/pages/chat/index.tsx", text: 'const s = { color: "#ffffff" };' }] }),
  );
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes("写死颜色") && p.includes("#ffffff")), res.problems.join(" | "));
});

test("判红：运行期配色里冒出一个表里没有的 token", () => {
  const mirror = read(MIRROR_REL).replace(
    '"--mp-ink-2"',
    '"--mp-ink-madeup": { light: "#123456", dark: "#654321" },\n  "--mp-ink-2"',
  );
  const res = evaluateMobileDark(liveInputs({ miniappPalette: mirror }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes("--mp-ink-madeup")), res.problems.join(" | "));
});

test("判红：运行期配色没有 watchScheme（canvas 是位图，不会自己变色）", () => {
  const mirror = read(MIRROR_REL).replace("export function watchScheme", "export function watchSchemeGone");
  const res = evaluateMobileDark(liveInputs({ miniappPalette: mirror }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes("watchScheme")), res.problems.join(" | "));
});

test("注释里的颜色不算写死（说明文字经常引用 hex）", () => {
  const src = '// 这里原本是 #ffffff\n/* #000 也不行,注释不算 */\nconst s = { color: c("--mp-ink") };';
  assert.deepEqual(findHardcodedHexInTs(src), []);
  assert.equal(findHardcodedHexInTs('const a = "#ffffff"').length, 1);
});

test("底色亮度：三种实际会出现的写法都算得出来", () => {
  assert.equal(parseColorLuma("rgb(255, 255, 255)"), 1);
  assert.equal(parseColorLuma("rgb(0,0,0)"), 0);
  assert.equal(parseColorLuma("oklch(0.16 0 0)"), 0.16);
  assert.equal(parseColorLuma("#ffffff"), 1);
  assert.equal(parseColorLuma("oklch(0 0 0 / 0.6)"), 0);
  assert.equal(parseColorLuma("hsl(0 0% 50%)"), null, "不认识的写法要如实返回 null，不能猜");
});

test("视口门：深色跑必须真的暗（白底截图不能冒充深色）", () => {
  const measurement = { viewportWidth: 390, scrollWidth: 390, backdrop: { color: "oklch(1 0 0)" } };
  const dark = evaluatePage({ url: "/chat", measurement, scheme: "dark" });
  assert.equal(dark.ok, false);
  assert.ok(dark.violations.some((v) => v.kind === "backdrop-mismatch"), dark.violations.map((v) => v.kind).join(","));
  const light = evaluatePage({ url: "/chat", measurement, scheme: "light" });
  assert.ok(!light.violations.some((v) => v.kind === "backdrop-mismatch"));
  assert.equal(dark.metrics.backdrop.luma, 1);
  assert.ok(dark.metrics.backdrop.luma > BACKDROP_FLOOR.dark);
});

test("视口门：浅色跑底色偏暗同样判红（反过来也要管）", () => {
  const measurement = { viewportWidth: 390, scrollWidth: 390, backdrop: { color: "oklch(0.16 0 0)" } };
  const light = evaluatePage({ url: "/chat", measurement, scheme: "light" });
  assert.ok(light.violations.some((v) => v.kind === "backdrop-mismatch"));
  const dark = evaluatePage({ url: "/chat", measurement, scheme: "dark" });
  assert.ok(!dark.violations.some((v) => v.kind === "backdrop-mismatch"));
});

test("视口门：底色写法认不出来时判红（没测到 ≠ 测了没问题）", () => {
  const measurement = { viewportWidth: 390, scrollWidth: 390, backdrop: { color: "hsl(0 0% 50%)" } };
  const res = evaluatePage({ url: "/chat", measurement, scheme: "dark" });
  assert.ok(res.violations.some((v) => v.kind === "backdrop-unparsed"));
});
