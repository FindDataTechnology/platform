// scripts/check-design-tokens.mjs 的判据测试。
//
// 每条负例都在 mkdtempSync 的临时夹具上改一处真文件（真 tokens.css / 真消费包
// styles.css 的副本），跑 `node scripts/check-design-tokens.mjs --root <夹具>` 子进程，
// 断言退出码 1 且点名预期的 kind —— 判据必须真的会红，红不了的门等于没有。

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-design-tokens.mjs", import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(SCRIPT), "..");
const FIXTURE_DIRS = [
  "packages/facet-tokens",
  "packages/facet-components/src",
  "packages/chat-kit/src",
];

/** 拷真实文件到临时夹具；mutate(rel, read, write) 里改东西。 */
function fixture(mutate = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fd-tokens-"));
  for (const rel of FIXTURE_DIRS) {
    fs.mkdirSync(path.join(dir, rel), { recursive: true });
    for (const f of fs.readdirSync(path.join(REPO_ROOT, rel))) {
      if (!f.endsWith(".css") && !f.endsWith(".json")) continue;
      fs.copyFileSync(path.join(REPO_ROOT, rel, f), path.join(dir, rel, f));
    }
  }
  const read = (rel) => fs.readFileSync(path.join(dir, rel), "utf8");
  const write = (rel, text) => fs.writeFileSync(path.join(dir, rel), text);
  mutate(read, write);
  return dir;
}

function run(dir) {
  const r = spawnSync(process.execPath, [SCRIPT, "--root", dir], { encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const CSS = "packages/facet-tokens/tokens.css";
const JSONF = "packages/facet-tokens/tokens.json";
const FC = "packages/facet-components/src/styles.css";
const CHAT = "packages/chat-kit/src/styles.css";

test("正例：真源 + 真消费包（零字面色值）exit 0，报 coverage 与对比度计数", () => {
  const { status, out } = run(fixture());
  assert.equal(status, 0, out);
  // Counts grow with the token layer (12-31: 35 colors / 85 scalars / 165
  // aliases) — pin the shape and full coverage, not one historical snapshot.
  assert.match(out, /共享源 35 色对\/\d+ 标量\/\d+ 别名自洽/);
  assert.match(out, /coverage 100%（(\d+)\/(\d+)）、100%（(\d+)\/(\d+)）/);
  const [, r1, t1, r2, t2] = out.match(/coverage 100%（(\d+)\/(\d+)）、100%（(\d+)\/(\d+)）/);
  assert.equal(r1, t1, "facet-components coverage must be complete");
  assert.equal(r2, t2, "chat-kit coverage must be complete");
  assert.match(out, /62\/62 对过 AA/);
});

test("负例 1：消费包新增字面色值 → exit 1 并点名 file:line", () => {
  const { status, out } = run(
    fixture((read, write) => {
      write(FC, `${read(FC)}\n.fc-x { color: #123456; }\n`);
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /literal-color packages\/facet-components\/src\/styles\.css:\d+.*#123456/);
});

test("负例 2：消费包引用未登记 token（且本文件未声明）→ exit 1 点名 var 名", () => {
  const { status, out } = run(
    fixture((read, write) => {
      write(CHAT, `${read(CHAT)}\n.fd-x { color: var(--fd-chat-ghost); }\n`);
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /unregistered-token packages\/chat-kit\/src\/styles\.css:\d+.*--fd-chat-ghost/);
});

test("负例 3：颜色未成对（dark 值缺失）→ exit 1", () => {
  const { status, out } = run(
    fixture((read, write) => {
      write(CSS, read(CSS).replace(/--muted: light-dark\([^;]+;/, "--muted: light-dark(oklch(0.96 0 0));"));
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /unpaired-color packages\/facet-tokens\/tokens\.css.*--muted/);
});

test("负例 4：manifest 漂移（tokens.json 与 tokens.css 不同值）→ exit 1", () => {
  const { status, out } = run(
    fixture((read, write) => {
      const json = JSON.parse(read(JSONF));
      json.colors.primary.dark = "oklch(0.70 0.16 250)";
      write(JSONF, JSON.stringify(json, null, 2));
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /manifest-drift.*--primary dark/);
});

test("负例 5：悬空别名 → exit 1", () => {
  const { status, out } = run(
    fixture((read, write) => {
      write(FC, `${read(FC)}\n:root { --fc-x: var(--nonexistent-token); }\n`);
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /dangling-alias packages\/facet-tokens\/tokens\.css|unregistered-token packages\/facet-components.*--nonexistent-token/);
});

test("负例 6：缺 color-scheme → exit 1", () => {
  const { status, out } = run(
    fixture((read, write) => {
      write(CSS, read(CSS).replace(/color-scheme:\s*light dark;/, ""));
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /missing-color-scheme/);
});

test("负例 7：--muted-foreground 调低到对 --background 2.1:1（spec 原文场景）→ exit 1 并点名两 token", () => {
  // oklch L=0.74 在 0.98 背景上约 2.2:1；0.76 约 2.0:1 —— 取 0.76 保证确实低于 4.5。
  const { status, out } = run(
    fixture((read, write) => {
      write(CSS, read(CSS).replace(/--muted-foreground: light-dark\(oklch\([^)]*\)/, "--muted-foreground: light-dark(oklch(0.76 0 0)"));
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /contrast-below-aa.*light: --muted-foreground on --background = 2\.\d+:1（需 4\.5:1）/);
});

test("负例 8：消费包新增字面色值（baseline 已清零，只减不增）→ exit 1", () => {
  const { status, out } = run(
    fixture((read, write) => {
      // 1.2 清完字面色值后 baseline 为空；任何新写回的字面色值都必须判红。
      write(FC, `${read(FC)}\n.fc-x { color: #2563eb; }\n`);
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /literal-color packages\/facet-components\/src\/styles\.css:\d+.*#2563eb/);
});

test("负例 9：别名环（--a 指向 --b，--b 指回 --a）判不出值 → exit 1", () => {
  const { status, out } = run(
    fixture((read, write) => {
      const css = read(CSS)
        .replace(/--status-running: var\(--success\);/, "--status-running: var(--status-paused);")
        .replace(/--status-paused: var\(--muted-foreground\);/, "--status-paused: var(--status-running);");
      write(CSS, css);
      const json = JSON.parse(read(JSONF));
      json.tokens["status-running"] = "var(--status-paused)";
      json.tokens["status-paused"] = "var(--status-running)";
      write(JSONF, JSON.stringify(json, null, 2));
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /contrast-missing-token.*--status-(running|paused)/);
});

test("负例 10：tokens.json 少一个 token（名集不等）→ exit 1", () => {
  const { status, out } = run(
    fixture((read, write) => {
      const json = JSON.parse(read(JSONF));
      delete json.tokens["fd-chat-radius"];
      write(JSONF, JSON.stringify(json, null, 2));
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /token-set-mismatch packages\/facet-tokens\/tokens\.json: --fd-chat-radius/);
});

test("负例 11：单值颜色（light-dark 外的裸色值）算未成对 → exit 1", () => {
  const { status, out } = run(
    fixture((read, write) => {
      write(CSS, read(CSS).replace(/--ring: light-dark\([^;]+;/, "--ring: oklch(0.52 0.15 250);"));
    }),
  );
  assert.equal(status, 1, out);
  assert.match(out, /unpaired-color packages\/facet-tokens\/tokens\.css.*--ring/);
});

test("负例 12：var() fallback 内的字面色值不算违规（design.md D1）→ 不误伤 fallback", () => {
  const { status, out } = run(
    fixture((read, write) => {
      write(CHAT, `${read(CHAT)}\n:root { --fd-chat-x: var(--chat-accent, #654321); }\n`);
    }),
  );
  // 新增的是一处合法别名（var 指向登记名 + 字面 fallback），不产生任何违规。
  assert.equal(status, 0, out);
  assert.doesNotMatch(out, /#654321/);
});
