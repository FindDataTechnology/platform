// harness-skill-router 4.4 / 6.4 —— db 支撑的开/关目录集合与非己字节不变夹具
//
// 4.4: router 开 → skills patch 只剩 router 根（+stub 根）与直连技能各自目录；
//      router 关 → patch 回到开前的基线目录集合。
// 6.4: 开关前后，用户自有技能与记忆块（router 台账未记录的字节）逐字节不变；
//      router 只写 custom-skills/router 与其 .stubs 子树。
//
// 临时 sqlite + 临时 PLATFORM_DATA_DIR，跑完即随 /tmp 回收，不碰真实用户数据。
// Run: node --test scripts/test-skill-router-dirs.mjs

import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const home = mkdtempSync(path.join(tmpdir(), "router-dirs-"));
process.env.DSH_HOME = home;
process.env.DB_PATH = path.join(home, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(home, "data");
process.env.PERSONA_SCOPED_SKILLS = "1";
process.env.FACET_APPLIED_PATH = path.join(home, "applied.json");

const PACK_ID = "dir-probe-pack";
// 不在目录册里的 preset id → resolvePersona 返回 null → full 模式（用户根 + 全部 pack 根）。
const FULL_PRESET = "full-scope-probe";

const db = await import("../db.js");
await db.initDb();
const sm = await import("../skill-materialize.js");
const { storeDir } = await import("../paths.js");
const dsh = await import("../dsh-profile.js");

const MATERIALIZE_DIR = storeDir("custom-skills");
const packRoot = sm.packSkillsRoot(PACK_ID);
const ROUTER_SEGMENT = path.join("custom-skills", "router");

function seedSkill(name, { originPackId = null, description, content } = {}) {
  const row = db.addCustomSkill({
    name,
    description: description || `desc ${name}`,
    content: content || `body ${name}`,
    originPackId,
  });
  sm.writeSkill(row);
  return row;
}

seedSkill("route-a", { originPackId: PACK_ID });
seedSkill("route-b", { originPackId: PACK_ID });
seedSkill("direct-one", { originPackId: PACK_ID });
seedSkill("user-plain", {});
db.setSkillDirectOverrides(["direct-one", "user-plain"]);
db.setSkillRouterEnabled(false);

// 快照整个 data 目录的 relpath → 字节；excludeRouter 时跳过 router 台账自写子树。
function snapshot(excludeRouter) {
  const out = {};
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      const r = rel ? path.join(rel, e.name) : e.name;
      if (excludeRouter && (p.includes(path.sep + "router" + path.sep) || p.endsWith(".stubs"))) continue;
      if (e.isDirectory()) walk(p, r);
      else out[r] = readFileSync(p);
    }
  };
  walk(process.env.PLATFORM_DATA_DIR, "");
  return out;
}

test("OFF: baseline lists materialize root + pack root, carries no router root", async () => {
  const baseline = await dsh.personaSkillDirs(FULL_PRESET);
  assert.ok(baseline.includes(MATERIALIZE_DIR), "baseline must include the flat user root");
  assert.ok(baseline.includes(packRoot), "baseline must include the pack root");
  for (const d of baseline) {
    assert.ok(!d.includes(ROUTER_SEGMENT), `baseline must not carry a router root: ${d}`);
  }
});

test("ON: routed skills collapse into the router root; direct skills keep their own dir", async () => {
  db.setSkillRouterEnabled(true);
  const on = await dsh.personaSkillDirs(FULL_PRESET);

  const routerRoot = on.find((d) => d.includes(ROUTER_SEGMENT));
  assert.ok(routerRoot, "on patch must carry the router root");
  assert.ok(on.some((d) => d.endsWith(".stubs")), "on patch must carry the router stub root");

  const directDirs = on
    .filter((d) => !d.includes(ROUTER_SEGMENT) && !d.endsWith(".stubs"))
    .sort();
  // 直连技能：pack 自有 direct-one 留自己的技能目录；用户自有 user-plain 留用户根技能目录。
  assert.deepEqual(directDirs, [
    path.join(packRoot, "direct-one"),
    path.join(MATERIALIZE_DIR, "user-plain"),
  ].sort());

  const body = readFileSync(path.join(routerRoot, "SKILL.md"), "utf8");
  assert.ok(body.includes("route-a"), "router body must list routed route-a");
  assert.ok(body.includes("route-b"), "router body must list routed route-b");
  assert.ok(!body.includes("direct-one"), "router body must not list the direct exception");
  assert.ok(!body.includes("user-plain"), "router body must not list the user direct exception");
});

test("OFF again: patch returns the baseline set; router bytes retracted; owned/user content byte-identical", async () => {
  const ownedBefore = snapshot(true);

  db.setSkillRouterEnabled(false);
  const off = await dsh.personaSkillDirs(FULL_PRESET);

  assert.ok(!off.some((d) => d.includes(ROUTER_SEGMENT)), "off patch must not carry a router root");
  assert.ok(!off.some((d) => d.endsWith(".stubs")), "off patch must not carry stub root");

  const ownedAfter = snapshot(true);
  assert.deepEqual(ownedAfter, ownedBefore, "non-router bytes (user skills, memory blocks) must be byte-identical");

  // 撤回：router 正文已删；stub 文件退化为纯 frontmatter 外壳（managed block 已剥离，
  // 台账记录已回收）——这是既有撤回契约，空壳目录残留不视为字节留存。
  const routerRoot = sm.routerRootPath("skill-router");
  assert.ok(!existsSync(path.join(routerRoot, "SKILL.md")), "router SKILL.md must be retracted");
  for (const name of ["route-a", "route-b"]) {
    const stub = path.join(routerRoot + ".stubs", name, "SKILL.md");
    if (existsSync(stub)) {
      const text = readFileSync(stub, "utf8");
      assert.ok(!text.includes(":begin -->"), `stub ${name} managed block must be stripped`);
    }
  }
  // 用户自有技能内容原样保留。
  assert.ok(readFileSync(path.join(MATERIALIZE_DIR, "user-plain", "SKILL.md"), "utf8").includes("body user-plain"));
});

// 4.1 regression, end-to-end: the composed-root walk looks entries up by their
// ON-DISK segment (safeDir), not by the raw name. Keying on the raw name made
// every such skill vanish from the patch while routing was on — it was neither
// routed nor listed as a direct dir.
test("a routed skill whose name safeDir() rewrites still reaches the router body", async () => {
  const name = "数据 助手";
  const row = db.addCustomSkill({ name, description: "unsafe-name skill", content: "body\n", originPackId: PACK_ID });
  sm.writeSkill(row);

  db.setSkillRouterEnabled(true);
  const on = await dsh.personaSkillDirs(FULL_PRESET);
  const routerRoot = on.find((d) => d.includes(ROUTER_SEGMENT));
  assert.ok(routerRoot, "router root must be composed");
  const body = readFileSync(path.join(routerRoot, "SKILL.md"), "utf8");
  assert.ok(body.includes(name), `router body must list ${name} (dir ${sm.skillDirName(name)} != name)`);

  db.setSkillRouterEnabled(false);
  await dsh.personaSkillDirs(FULL_PRESET);
});
