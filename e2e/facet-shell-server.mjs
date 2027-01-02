// Real facet service for the shell smoke spec (fix-facet-packs-crash): boots
// facet/index.js on loopback with no Logto config (the local posture, so whoami
// answers owner@local; specs that need the anonymous face mock /api/whoami —
// the established pattern), a throwaway DATA_ROOT, and one seeded public pack
// (direct SQLite insert — the established hermetic seeding pattern; the service
// owns schema creation, so seeding waits for its health check). The thin SPA is
// built from facet/web src, matching the deployed image (Dockerfile builds
// facet/web at image build), so the spec is a sentinel on SOURCE — the
// committed dist is never what production serves.
//
// Part of the Playwright webServer command chain (same process group, killed
// on teardown). Port: E2E_FACET_SHELL_PORT (default 3209).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import {
  DASHBOARD_STORE_SUBDIR,
  dashboardRootFor,
  materializeDashboardAssets,
  planDashboardAssets,
} from "../lib/pack-dashboard-spec.js";

const repo = path.resolve(import.meta.dirname, "..");
// Lane prerequisite, enforced instead of merely warned: since 879c7b707
// (2026-11-23) registry-bridge.js imports `market-origin.ts`, and
// `facet/index.js` is reachable from it. Node < 22.6 cannot load a `.ts` module
// — the service exits with ERR_UNKNOWN_FILE_EXTENSION and the lane only reports
// "facet shell never became healthy" after a 170s poll, which reads like a
// product fault. This harness's OWN build step needs the same version (it
// imports `facet/web/vite.config.ts` by absolute path). CI pins node 25
// (.github/workflows/ci.yml); a local `node` on 20 is the common miss.
//
// Measured 2026-12-15 on this worktree: the shell that runs Playwright resolved
// `node` to v20.20.2 (a toolchain shim earlier on PATH than homebrew), both
// `.ts` imports above answered ERR_UNKNOWN_FILE_EXTENSION, and the run reported
// nothing but `Timed out waiting 180000ms from config.webServer` — the same
// command with v26 first on PATH passed 10/10. So: if this process is on a node
// that cannot do the job, RE-EXEC the harness under a node that can, before any
// temp dir or child is created; and pin every child below to `process.execPath`
// (a bare "node" would re-resolve the shim and reintroduce the split).
const MIN_NODE_MAJOR = 22;
const currentMajor = Number(process.versions.node.split(".")[0]);
if (currentMajor < MIN_NODE_MAJOR) {
  const majorOf = (bin) => {
    const r = spawnSync(bin, ["-v"], { encoding: "utf8", timeout: 10_000 });
    if (r.status !== 0 || !r.stdout) return 0;
    return Number(r.stdout.trim().replace(/^v/, "").split(".")[0]) || 0;
  };
  const candidates = [
    process.env.FACET_E2E_NODE, // explicit override wins
    "/opt/homebrew/bin/node", // this machine's real toolchain (v26)
    "/usr/local/bin/node",
    ...(process.env.PATH || "").split(path.delimiter).map((d) => (d ? path.join(d, "node") : "")),
  ];
  const tried = new Set();
  let upgraded = null;
  for (const cand of candidates) {
    if (!cand || tried.has(cand)) continue;
    tried.add(cand);
    let stat;
    try {
      stat = fs.statSync(cand);
    } catch {
      continue; // not installed
    }
    if (!stat.isFile() && !stat.isSymbolicLink()) continue;
    if (majorOf(cand) >= MIN_NODE_MAJOR) {
      upgraded = cand;
      break;
    }
  }
  if (!upgraded) {
    console.error(
      `[facet-shell] node ${process.versions.node} cannot run this lane, and no node >= ` +
        `${MIN_NODE_MAJOR} was found (tried: ${[...tried].join(", ") || "none"}). Both the facet ` +
        "entry and this harness's build import a `.ts` module, which older node rejects with " +
        "ERR_UNKNOWN_FILE_EXTENSION — the lane would die as a 170s health timeout that looks " +
        "like a product fault. Install a newer node or point FACET_E2E_NODE at one.",
    );
    process.exit(1);
  }
  console.warn(
    `[facet-shell] node ${process.versions.node} is too old for this lane (needs >= ` +
      `${MIN_NODE_MAJOR}, .ts imports) — re-exec under ${upgraded}.`,
  );
  // Blocking on purpose: the module body below must not run in this process, or
  // the child and the parent would each create the throwaway stores and race for
  // the port.
  const child = spawn(upgraded, [process.argv[1], ...process.argv.slice(2)], {
    stdio: "inherit",
    env: process.env,
  });
  const code = await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)));
  process.exit(code);
}
// Every child below inherits this binary, never a PATH lookup.
const NODE = process.execPath;
const PORT = Number(process.env.E2E_FACET_SHELL_PORT || 3209);
// The port must be OURS. Playwright's `reuseExistingServer: false` guards the 壹座
// entry, but this harness spawns a SECOND service on its own port and had no such
// guard. If a previous partial run leaves a facet process listening (measured
// 2026-12-15: an orphaned `node server.js` held 127.0.0.1:3100 and the next
// Playwright run died at "Timed out waiting 180000ms from config.webServer" with
// no test executed), the health poll below passes against THAT process, the two
// install seeds land in a fresh temp DB nobody reads, and every assertion judges
// a different tree than the one this run built — a false GREEN if the orphan
// carries the feature, a false RED if it does not. Refuse, and name the port.
{
  const occupied = await new Promise((resolve) => {
    const probe = net.connect({ host: "127.0.0.1", port: PORT });
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false)); // ECONNREFUSED = free, the normal case
  });
  if (occupied) {
    console.error(
      `[facet-shell] something is already listening on 127.0.0.1:${PORT}. This harness ` +
        "would health-pass against that process and seed a temp DB it never reads, so every " +
        "assertion downstream would judge a foreign tree (false green if it carries the " +
        "feature). Kill it (lsof -nP -iTCP:" +
        PORT +
        " -sTCP:LISTEN) or pick another E2E_FACET_SHELL_PORT; not starting.",
    );
    process.exit(1);
  }
}
const webDir = path.join(repo, "facet/web");
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "facet-shell-e2e-"));
// Site root for the generated static family (SITE_ROOT in facet/index.js serves
// `/generated/*` from FACET_SITE_ROOT, NOT from the SPA dist). The catalog
// "all" tab's per-species preview rows come from `/generated/counts.json`, which
// plaza-export produces at DEPLOY time — a bare `facet/web` build never emits it,
// so without this the shell spec's `catalog-all-preview-*` anchors never render
// in CI while the live site shows them (a harness fixture gap, not a product bug;
// 2026-11-25). Seed the minimal counts.json the preview reader expects.
const siteRoot = fs.mkdtempSync(path.join(os.tmpdir(), "facet-shell-site-"));
{
  fs.mkdirSync(path.join(siteRoot, "generated"), { recursive: true });
  const species = ["pack", "skill", "mcp", "facade", "data-anchor"];
  const preview = {};
  for (const s of species) preview[s] = [{ name: `${s} preview`, blurb: "e2e shell preview row" }];
  fs.writeFileSync(
    path.join(siteRoot, "generated", "counts.json"),
    JSON.stringify({ byCategory: [], preview }),
  );
}

// Always build unless explicitly skipped (FACET_SHELL_SKIP_BUILD=1, local
// fast iteration): a git checkout gives src and dist identical mtimes, so a
// staleness check would silently test the committed dist in CI.
//
// `npm run build` IS `check-locales.js && vite build`, so a missing locale key
// fails before vite ever runs. The copy gate is OWNED BY TASK 1.3
// (scripts/test-facet-shell-labels.mjs + scripts/check-locales.js are that
// acceptance) and re-fires on every image build — this lane is a sentinel on
// STRUCTURE (the spec deliberately asserts no translated copy), so it must not
// hard-depend on a sibling task's landed keys to run at all. Measured
// 2026-12-14: 16 facetShell.*/facetMine.* keys absent from all five locales.
// So: run check-locales, and fail the lane ONLY on keys outside this change's
// two namespaces — a real i18n regression anywhere else still reds the build
// here. Inside the namespaces the provenance keys ARE read by one assertion —
// through i18next interpolation, which drops the payload value on a missing
// key — so the build below injects test-owned fixture copy for exactly those
// keys; 1.3's landing closes the gap where it is owned.
const KNOWN_LANE_KEY_GAPS = /^(facetShell|facetMine)\./;
if (process.env.FACET_SHELL_SKIP_BUILD !== "1") {
  const locales = spawnSync(NODE, ["scripts/check-locales.js"], { cwd: repo, encoding: "utf8" });
  if (locales.status !== 0) {
    // check-locales writes its OK lines to stdout and EVERY finding to stderr
    // (measured 2026-12-14: all 16 missing keys were stderr-only — the earlier
    // stdout-only read reported "red on 0 keys", i.e. `outside` was permanently
    // empty and a real regression anywhere in the bundle rode the fixture).
    const output = `${locales.stdout ?? ""}${locales.stderr ?? ""}`;
    const missing = output
      .split("\n")
      .map((l) => l.match(/^\s+-\s+(\S+)\s+←\s/)?.[1])
      .filter(Boolean);
    const outside = missing.filter((k) => !KNOWN_LANE_KEY_GAPS.test(k));
    // A red is tolerated ONLY when it is fully accounted for by the single
    // block this lane knows about — "<N> NEW key(s) referenced in code" — with
    // every parsed key inside 1.3's namespaces and the count matching what was
    // parsed. Any other [check-locales] finding (bundle drift, duplicate keys,
    // empty values, ENFORCED_PREFIXES, a changed format) is someone else's
    // regression and MUST fail the lane rather than ride the fixture.
    //
    // "[check-locales] …: OK (N keys)" per-bundle lines ALSO start with the
    // tag (measured 2026-12-14: 6 headings on this tree — 5 OK + the NEW-key
    // block — so a plain `headings.length === 1` never matched and a red this
    // lane owns was misreported as "cannot attribute"). Findings are the lines
    // that are NOT OK lines; there must be exactly one, and it must be the
    // NEW-key heading whose count equals what was parsed.
    const findings = output
      .split("\n")
      .filter((l) => l.startsWith("[check-locales]") && !/: OK \(\d+ keys\)$/.test(l));
    const newKeyHeading =
      findings.length === 1
        ? findings[0].match(
            /^\[check-locales\] (\d+) NEW key\(s\) referenced in code but absent from every locale:\s*$/,
          )
        : null;
    const accountedFor = Boolean(newKeyHeading) && Number(newKeyHeading[1]) === missing.length;
    if (!accountedFor || outside.length) {
      console.error(
        `[facet-shell] facet/web build blocked: check-locales failed for reasons this lane ` +
          `cannot attribute to task 1.3 (parsed ${missing.length} missing key(s)` +
          `${outside.length ? `, outside facetShell.*/facetMine.*: ${outside.join(", ")}` : ""}). ` +
          "A real i18n regression must red this lane, not ride the fixture. " +
          "Fix the keys (or this predicate, if check-locales changed its output shape).\n" +
          output.trim(),
      );
      process.exit(1);
    }
    console.warn(
      `[facet-shell] check-locales red on ${missing.length} facetShell.*/facetMine.* keys ` +
        "(add-facet-pack-dashboard-ia task 1.3 owns them). Building anyway: this spec " +
        "asserts structure, not copy, and the fixture below supplies interpolating strings " +
        "for the two keys its provenance assertion reads.",
    );
  }
  // Direct vite build — `npm run build` would re-run check-locales above.
  // Programmatic (not `npx vite build`) so the locale-fixture plugin below can
  // ride THIS lane's build only: facet/web/vite.config.ts is loaded verbatim by
  // absolute path (node >= 22.6 strips its types; its `import.meta.dirname`
  // still resolves to facet/web, so every alias stays exact), merged with
  // configFile:false so vite's own loader cannot add a second react()/tailwind
  // instance.
  //
  // The fixture (add-facet-pack-dashboard-ia 1.4): the spec's provenance claim
  // — the read face's sources/sampledAt ride the sub-view verbatim — is judged
  // through i18next interpolation, which renders BARE KEYS when a key is
  // missing, dropping the payload value entirely. Task 1.3 owns the real copy;
  // until it lands, this hook supplies TEST-OWNED interpolating strings for
  // exactly the two keys an assertion reads, per locale, only while missing.
  // Once 1.3 lands, every key exists → hook returns null → the real file is
  // served untouched. It is therefore a fixture, not a second copy gate: 1.3's
  // own acceptance (check-locales + test-facet-shell-labels) still judges copy.
  const { createRequire } = await import("node:module");
  const requireFromWeb = createRequire(path.join(webDir, "package.json"));
  const vite = await import(pathToFileURL(requireFromWeb.resolve("vite")).href);
  const { default: baseConfig } = await import(
    pathToFileURL(path.join(webDir, "vite.config.ts")).href
  );
  const MYPACKS_FIXTURE = {
    sources: "sources: {{sources}}",
    sampledAt: "sampled at {{date}}",
  };
  const localeFixturePlugin = {
    name: "facet-e2e-mypacks-locale-fixture",
    enforce: "pre",
    load(id) {
      if (
        !id.split(path.sep).join("/").includes("/web/src/locales/") ||
        !id.endsWith("common.json")
      ) {
        return null;
      }
      let obj;
      try {
        obj = JSON.parse(fs.readFileSync(id, "utf8"));
      } catch {
        return null; // not our concern; let vite's own json plugin fail if it is broken
      }
      // Explicit branches, not `??=` in an expression: the repo's lint gate
      // refuses noAssignInExpressions, and this file ships to CI.
      if (!obj.facetMine) obj.facetMine = {};
      const mine = obj.facetMine;
      const injected = [];
      for (const [key, value] of Object.entries(MYPACKS_FIXTURE)) {
        if (mine.mypacks?.[key] === undefined) {
          if (!mine.mypacks) mine.mypacks = {};
          mine.mypacks[key] = value;
          injected.push(key);
        }
      }
      // RED PROBE for the naming claim (review 2.1 must-fix 3; criterion-must-fire
      // on real data). The spec's "两种看板不同名" test compares the two rendered
      // headings, and on today's tree that comparison is trivially true because
      // `facetMine.mypacks.title` is still missing (1.3 open) and renders as its
      // raw key — a string that can never equal the chart face's title. So the
      // green alone does not prove the MUST NOT fires. With this flag the mine
      // face renders the CHART face's own title, i.e. the exact forbidden shape
      // (zh「我的看板」 on both faces), and the same test must RED on distinctness:
      //   E2E_FACET_DASHBOARD_TITLE_COLLISION=1 npx playwright test \
      //     e2e/facet-pack-dashboard-ia.spec.js --project=fast -g 不同名
      // Unset (the acceptance command) it is inert; 1.3 landing does not disable it.
      if (process.env.E2E_FACET_DASHBOARD_TITLE_COLLISION === "1") {
        const colliding = mine.dashboards?.title;
        if (typeof colliding !== "string" || colliding.trim() === "") {
          console.error(
            "[facet-shell] E2E_FACET_DASHBOARD_TITLE_COLLISION=1 needs facetMine.dashboards.title " +
              "in the bundle to collide with; this bundle has none, so the probe would pass vacuously.",
          );
          process.exit(1);
        }
        if (!mine.mypacks) mine.mypacks = {};
        mine.mypacks.title = colliding;
        injected.push("title(collision-probe)");
        console.warn(
          `[facet-shell] RED PROBE: facetMine.mypacks.title forced to the chart face's ` +
            `"${colliding}" in ${path.basename(path.dirname(id))}/common.json — the 不同名 test ` +
            "is EXPECTED to fail on distinctness in this run.",
        );
      }
      if (injected.length === 0) return null; // 1.3 landed — serve the real file
      console.warn(
        `[facet-shell] injected e2e fixture copy for ${injected.join(", ")} into ${path.basename(path.dirname(id))}/common.json ` +
          "(facetMine.mypacks — add-facet-pack-dashboard-ia task 1.3 owns the real strings)",
      );
      return JSON.stringify(obj);
    },
  };
  // Timed because the health deadline below used to read like a product fault:
  // the build is the only unbounded step before the service exists, and on a
  // cold cache it dominates the lane's whole budget. A measured "built in Xs"
  // line lets the next reader tell build time from boot time.
  const buildStartedAt = Date.now();
  try {
    await vite.build(
      vite.mergeConfig(baseConfig, {
        configFile: false,
        root: webDir,
        plugins: [localeFixturePlugin],
        logLevel: "warn",
      }),
    );
    console.log(`[facet-shell] facet/web built in ${Date.now() - buildStartedAt}ms`);
  } catch (err) {
    console.error("[facet-shell] facet/web vite build failed — the shell never starts, so the " +
      "health poll downstream will time out (170s) and read like a product fault.");
    console.error(err);
    process.exit(1);
  }
}

// Store root for facet's platform-level stores. `facet/pack-dashboard-routes.js`
// defaults its dashboard root to `storeDir("pack-dashboards")`, which reads
// PLATFORM_DATA_DIR — unset there it would warn and pin to the REPO ROOT, so
// this harness states one throwaway root explicitly and seeds dashboard bytes
// under it (add-facet-pack-dashboard-ia 1.4). The service and the seed below
// read the SAME value.
//
// `platformDbPath` is the OTHER half of the same statement: `GET /api/mypacks`
// projects the platform DB's `installed_packs` ledger (db.js), so the facet role
// needs a platform DB of its own. Left to inherit, DB_PATH in the fast lane
// points at 壹座's shared app.db — seeding installs there would leak this spec's
// fixtures into every other spec's `/api/mypacks` reads. One deployment, one
// store: facet gets its own file under its own store root, exactly like the
// facet pod's volume in production.
//
// Hermetic by construction: both paths derive from `dataRoot` ONLY, never from
// the ambient environment. A developer's shell can carry a real
// `PLATFORM_DATA_DIR` (measured 2026-12-14: `/Users/<user>/.facet/data`), and
// inheriting it would seed this spec's two installs into a live store — the run
// would stop being hermetic and would leak rows into whatever else reads that
// ledger. The child below is *given* PLATFORM_DATA_DIR explicitly; the parent
// never takes one in.
const platformDataDir = path.join(dataRoot, "platform");
const platformDbPath = path.join(platformDataDir, "data", "app.db");

// The facet role's entry is `facet/index.js`, and it never opens the platform
// DB (`../db.js`): there is no `initDb()` caller anywhere under `facet/`, so
// `GET /api/mypacks` can only answer `store_not_ready` and
// `/api/pack-dashboard/*` can only 404 — even when DB_PATH points at a real
// `installed_packs` ledger. Opening that ledger is this spec's PRECONDITION
// (the scenario reads "WHEN the ledger has two rows"), so the harness performs
// it with the product's own opener before the entry, exactly as server.js:2162
// does. That makes the default boot *fixture setup*, not a different product:
// every route/reader/UI assertion still runs real code against a real SQLite
// file. What it does NOT prove is deployment wiring — the facet pod's own
// `node facet/index.js` has no such caller and no platform-DB mount
// (docs/pack-marketplace.md §2.1); that gap is reported separately and is why
// this wrapper is stated here instead of hidden.
//
// `E2E_FACET_PLATFORM_DB_BOOTSTRAP=0` runs the deployed boot shape. This spec
// then fails by design at the store_not_ready gate (see its first test), which
// is the intended way to observe the gap: the acceptance command carries no
// env, so the harness must default to the shape that can satisfy the
// precondition.
const platformDbBootstrap = process.env.E2E_FACET_PLATFORM_DB_BOOTSTRAP !== "0";
if (platformDbBootstrap) {
  console.warn(
    "[facet-shell] opening the platform DB before the facet entry (db.initDb(), the same " +
      "opener server.js uses): this judges the mypacks IA against a real ledger. " +
      "E2E_FACET_PLATFORM_DB_BOOTSTRAP=0 runs the deployed boot shape (store_not_ready).",
  );
}
const serviceArgv = platformDbBootstrap
  ? [
      "--input-type=module",
      "-e",
      "const db = await import('./db.js'); await db.initDb(); await import('./facet/index.js');",
    ]
  : ["facet/index.js"];
const service = spawn(NODE, serviceArgv, {
  cwd: repo,
  stdio: "inherit",
  env: {
    ...process.env,
    PORT: String(PORT),
    // 2026-12-26: local FACET runtime is PostgreSQL-only; e2e keeps its
    // hermetic SQLite fixture by setting this explicit test-only flag.
    PLATFORM_ALLOW_SQLITE_TESTS: "1",
    FACET_DATA_ROOT: dataRoot,
    PLATFORM_DATA_DIR: platformDataDir,
    // Pin the platform DB the read face projects, so the seed below and the
    // service cannot disagree about which ledger is being proven.
    DB_PATH: platformDbPath,
    FACET_WEB_DIST: path.join(webDir, "dist"),
    FACET_SITE_ROOT: siteRoot,
    // Loopback + no Logto = the local posture (owner@local): the shell's mine
    // sub-view is a signed-in face, so the anonymous-but-local identity is what
    // makes it reachable. Stated, not inherited: a HOST-less run would read as
    // "bind_not_loopback" and every mypacks read would 401.
    HOST: "127.0.0.1",
    // Deliberately no Logto env: anonymous face is a supported degradation of
    // the real service. The internal token arms the proxy identity channel
    // (add-facet-content-management e2e drives the data plane with real
    // forwarded identities); groups line up so creator/admin authorization is
    // exercisable. No usage-source env: the curation board's honest
    // degradation is part of what the spec sees.
    FACET_INTERNAL_TOKEN: process.env.E2E_FACET_TOKEN || "e2e-facet-token",
    PACK_CREATOR_GROUPS: "creators,admin",
    ADMIN_GROUPS: "admin",
    // Registry source (add-facet-infra-pages): the e2e registry stub gives the
    // MCP catalog real entries (tools + provenance) and a skills pair, so the
    // shell sentinel exercises the depth view and skills catalog for real.
    REGISTRY_URL: process.env.E2E_REGISTRY_URL || "http://127.0.0.1:4599",
    MARKET_REGISTRY_TOKEN: process.env.E2E_REGISTRY_TOKEN || "e2e-registry-token",
  },
});
service.on("exit", (code) => {
  console.error(`[facet-shell] facet service exited early (code ${code})`);
  process.exit(1);
});

// Schema is created at boot — wait for health before seeding.
const deadline = Date.now() + 30_000;
let healthLogged = false;
for (;;) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/health`);
    if (r.ok) {
      // Playwright's chain polls this same URL; state that our own service
      // passed it before the seed lines below, so a later seed failure cannot
      // be misread as the service never coming up.
      if (!healthLogged) {
        console.log(`[facet-shell] service healthy on http://127.0.0.1:${PORT}/api/health`);
        healthLogged = true;
      }
      break;
    }
  } catch { /* not up yet */ }
  if (Date.now() > deadline) {
    console.error("[facet-shell] facet service never became healthy");
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 200));
}

const db = new Database(path.join(dataRoot, "packs.db"));
const now = Date.now();
db.prepare(
  `INSERT INTO packs (id, author_email, created_at, unlisted, visibility, category, domains) VALUES (?, ?, ?, 0, 'public', ?, ?)`,
  // domains (overhaul-market-catalog-presentation P1): a declared domain set so
  // the shell spec can drive the two-row facet strip (line axis + domain axis).
).run("facet-shell-smoke", "smoke@e2e.local", now, "wire", JSON.stringify(["investing"]));
db.prepare(
  `INSERT INTO pack_versions (pack_id, version, name, description, tags, manifest, author_email, published_at)
   VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
).run(
  "facet-shell-smoke",
  "FACET 壳冒烟包",
  "壳冒烟哨兵包。",
  JSON.stringify(["shell-smoke"]),
  // The seed carries a line-mappable category and an en overlay (overhaul-
  // market-catalog-presentation P0): the shell spec's locale-switch test
  // drives the real server path — canonical zh line word + projected chip
  // label, cross-track search, and the dialog's language refetch.
  JSON.stringify({
    name: "FACET 壳冒烟包",
    description: "壳冒烟哨兵包。这是第二句，用来钉卡片承诺位只取首句。",
    notes: "壳冒烟哨兵包的版本说明。",
    guide: {
      steps: [
        { title: "第一步", body: "说明一" },
        { title: "第二步", body: "说明二" },
        { title: "第三步", body: "说明三" },
      ],
      examples: [{ title: "示例问法", text: "示例指令哨兵全文" }],
    },
    category: "wire",
    skills: [],
    mcpServers: [],
    agents: [],
    i18n: {
      en: {
        name: "Facet Shell Smoke Pack",
        description: "English sentinel description for the shell smoke pack.",
        notes: "English version note of the shell smoke pack.",
        tags: ["shell-smoke"],
        guide: {
          steps: [
            { title: "Step one", body: "English note one" },
            { title: "Step two", body: "English note two" },
            { title: "Step three", body: "English note three" },
          ],
        },
        skills: {},
        agents: {},
      },
    },
  }),
  "smoke@e2e.local",
  now,
);
// 第二支种子（overhaul-market-catalog-presentation P3 4.5）：带 v2 display 块，
// publishedAt 更早 → 排序在后，.first() 仍是无 display 的哨兵包（降级链用例
// 不被扰动）；它自己钉「声明的 display 进卡片与详情」的透传用例。
db.prepare(
  `INSERT INTO packs (id, author_email, created_at, unlisted, visibility, category, domains) VALUES (?, ?, ?, 0, 'public', ?, ?)`,
).run("facet-shell-v2", "smoke@e2e.local", now - 5000, "wire", JSON.stringify(["legal"]));
db.prepare(
  `INSERT INTO pack_versions (pack_id, version, name, description, tags, manifest, author_email, published_at)
   VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
).run(
  "facet-shell-v2",
  "显示 v2 包",
  "普通描述。第二句不该顶替声明承诺。",
  JSON.stringify(["v2"]),
  JSON.stringify({
    name: "显示 v2 包",
    description: "普通描述。第二句不该顶替声明承诺。",
    category: "wire",
    domain: ["legal"],
    identity: { mark: { kind: "glyph", value: "律" }, accent: "wire" },
    promise: "声明承诺：一屏可见的风险清单。",
    audience: ["legal"],
    outcomes: [
      { title: "风险清单", detail: "逐条定位到条款" },
      { title: "修订建议" },
    ],
    examples: [
      { title: "问风险", prompt: "声明示例提示词全文" },
      { title: "要建议", prompt: "给出修订建议" },
    ],
    skills: [{ name: "s", description: "d", content: "# s" }],
    mcpServers: [],
    agents: [],
  }),
  "smoke@e2e.local",
  now - 5000,
);
// ── 我的功能集 seeds (openspec: add-facet-pack-dashboard-ia 1.4) ──────────────
//
// `GET /api/mypacks` projects the deployed `installed_packs` ledger, so the
// mine sub-view is only testable with real installs. Two rows:
//   · facet-shell-dash   — declares `manifest.dashboard`; its bytes are
//     materialized through the SAME planner/installer path pack-store.js uses,
//     so the "打开看板" action is proven against the served tree, not a stub.
//   · facet-shell-nodash — installed but declares no dashboard: the row must
//     still render and must NOT carry an open action (no dead button).
// `facet-shell-smoke` above is a CATALOG pack and deliberately never installed,
// so the spec can prove "not installed ⇒ not listed".
const DASHBOARD_PACK_ID = "facet-shell-dash";
const PLAIN_PACK_ID = "facet-shell-nodash";
const dashboardManifest = {
  name: "看板哨兵包",
  description: "自带看板的自助哨兵包。",
  dashboard: {
    entry: "web/index.html",
    assetsDir: "web",
    title: "看板哨兵",
    files: {
      // The hosted URL addresses the pack the way the manifest does ("web/…"):
      // the bare pack URL serves `entry` from the same tree, so a relative
      // `app.js` would address the pack ROOT and be refused as outside
      // assetsDir (403, measured 2026-12-14). State the full pack-relative path.
      "web/index.html":
        '<!doctype html><html><body><h1 data-dashboard-sentinel="facet-shell-dash">看板哨兵 dashboard</h1><script src="web/app.js"></script></body></html>',
      "web/app.js": 'document.body.dataset.booted = "1";\n',
    },
  },
};
// Prove the seed is what an install would accept: a hand-written section that
// fails the manifest validator would seed a state the product can never reach.
const dashboardPlan = planDashboardAssets(dashboardManifest.dashboard);
if (!dashboardPlan.ok) {
  console.error("[facet-shell] seeded dashboard declaration is invalid:", dashboardPlan.errors);
  process.exit(1);
}
const dashboardRoot = dashboardRootFor(
  path.join(platformDataDir, DASHBOARD_STORE_SUBDIR),
  DASHBOARD_PACK_ID,
);
materializeDashboardAssets({ root: dashboardRoot, plan: dashboardPlan });
// The fixture must be the tree the route READS, not merely a tree the writer
// reported writing: `registerPackDashboardRoutes` resolves its root from
// `storeDir("pack-dashboards")`, which reads PLATFORM_DATA_DIR — the same value
// stated to the service above. A harness that materialized under a different
// root would 404 every asset, and that 404 reads exactly like a product
// regression. Check the resolved path of every declared file instead.
for (const file of dashboardPlan.files) {
  const abs = path.join(dashboardRoot, file.path);
  if (!fs.existsSync(abs)) {
    console.error(
      `[facet-shell] dashboard seed is not where the route reads it: ${abs} is missing ` +
        `(store root ${dashboardRoot}, declared path ${file.path}).`,
    );
    process.exit(1);
  }
}
// The ledger lives in the platform DB, whose schema is created by db.initDb()
// at the SERVICE's boot. A missing table here is not a harness bug — it means
// the facet process came up without opening its platform DB, so `/api/mypacks`
// answers `store_not_ready` and every dashboard URL 404s. Say that out loud
// instead of failing with a bare `no such table` (that stack reads like the
// harness seeded the wrong file — it is the file the service was told to use,
// stated above as DB_PATH), and keep the rest of the fast lane alive: only this
// spec depends on the installs.
fs.mkdirSync(path.dirname(platformDbPath), { recursive: true });
const platformDb = new Database(platformDbPath);
let installedSeeded = false;
try {
  platformDb.prepare("SELECT 1 FROM installed_packs LIMIT 1").get();
  installedSeeded = true;
} catch (err) {
  console.error(
    `[facet-shell] installed_packs is absent from ${platformDbPath}: E2E_FACET_PLATFORM_DB_BOOTSTRAP=0 ` +
      `(the deployed boot shape) or the bootstrap failed, so the read face can only answer ` +
      `store_not_ready and pack dashboards can only 404 ` +
      `(add-facet-pack-dashboard-ia 1.1/1.4). Skipping the install seeds so the rest of the ` +
      `fast lane runs; this spec will fail until this run uses the default bootstrap. ` +
      `Underlying error: ${err?.message ?? err}`,
  );
}
if (installedSeeded) {
  const nowIso = new Date(now).toISOString();
  const insertInstalled = platformDb.prepare(
    `INSERT INTO installed_packs (pack_id, name, version, manifest, report, installed_at, updated_at, source)
     VALUES (?, ?, ?, ?, '[]', ?, ?, ?)`,
  );
  insertInstalled.run(
    DASHBOARD_PACK_ID,
    dashboardManifest.name,
    1,
    JSON.stringify(dashboardManifest),
    nowIso,
    nowIso,
    "builtin",
  );
  insertInstalled.run(
    PLAIN_PACK_ID,
    "无看板哨兵包",
    2,
    JSON.stringify({ name: "无看板哨兵包", description: "只装不带看板的哨兵包。", skills: [] }),
    nowIso,
    nowIso,
    "market",
  );
  // The spec asserts the seeded rows are present, while boot-time builtin
  // bootstrap (knowledge/memory/zhiyu/ciyuan + domain packs) owns its own rows
  // in the same ledger. A seed that landed neither fixture row is still fatal;
  // extra builtin rows are legitimate product boot state, not a leaked seed.
  const landedIds = platformDb
    .prepare("SELECT pack_id FROM installed_packs")
    .all()
    .map((r) => r.pack_id);
  const missingFixtures = [DASHBOARD_PACK_ID, PLAIN_PACK_ID].filter((id) => !landedIds.includes(id));
  if (missingFixtures.length > 0) {
    console.error(
      `[facet-shell] installed_packs seed missing fixture row(s): ${missingFixtures.join(", ")} ` +
        `(landed ${landedIds.length} row(s) in ${platformDbPath}).`,
    );
    process.exit(1);
  }
  const builtinRows = landedIds.filter(
    (id) => id !== DASHBOARD_PACK_ID && id !== PLAIN_PACK_ID,
  );
  if (builtinRows.length > 0) {
    console.log(
      `[facet-shell] installed_packs also carries ${builtinRows.length} bootstrapped builtin row(s): ${builtinRows.join(", ")}`,
    );
  }
}
platformDb.close();
db.close();
// Report the read face once, AFTER the seed: it is the single fact every
// assertion in facet-pack-dashboard-ia.spec.js stands on, and stating it here
// separates "the fixture is wrong" from "the service answered wrong" in the
// gate log. Non-fatal on purpose — the rest of the fast lane shares this
// harness and must still run.
try {
  const readFace = await (await fetch(`http://127.0.0.1:${PORT}/api/mypacks`)).json();
  if (readFace?.store?.reason) {
    console.error(
      `[facet-shell] /api/mypacks reports store.reason="${readFace.store.reason}" with ` +
        `${readFace?.packs?.length ?? 0} pack(s), though ${platformDbPath} holds the seeded ` +
        `ledger: the facet entry has not opened that file (db.initDb() has no caller in ` +
        `facet/index.js). facet-pack-dashboard-ia.spec.js cannot fire against this boot shape.`,
    );
  } else {
    console.log(
      `[facet-shell] /api/mypacks is live: ${readFace?.packs?.length ?? 0} installed pack(s)`,
    );
  }
} catch (err) {
  console.error("[facet-shell] /api/mypacks probe failed:", err?.message ?? err);
}
// Install the mcp-local plugin (openspec: local-plugin-set): the catalog face IS
// the plugin now — without it /api/mcp-catalog is honestly empty and the shell
// spec's service-tab cards (catalog-card-mcp:*) never mount (snapshot 4168221
// e2e shard 2 red). Installing mirrors a production deployment of the feature
// instead of loosening the spec. The host syncs on registry mtime, so no
// restart is needed; the CLI writes the same registry file.
{
  const cli = path.join(repo, "facet/cli/facet.js");
  const pluginSrc = path.join(repo, "packs/mcp-local");
  // NODE, not a bare "node": this is the one remaining call site that would
  // otherwise re-resolve the PATH shim the re-exec above exists to escape, and
  // install the plugin under a different runtime than the service that reads it.
  const r = spawnSync(NODE, [cli, "plugin", "add", pluginSrc], {
    cwd: repo,
    stdio: "inherit",
    env: { ...process.env, FACET_DATA_ROOT: dataRoot, FACET_PLUGIN_ROOT: path.join(dataRoot, "plugins") },
  });
  if (r.status !== 0) {
    console.error("[facet-shell] mcp-local plugin install failed");
    process.exit(1);
  }
}

console.log(
  `[facet-shell] ready on http://127.0.0.1:${PORT} (seeded 2 public packs + ` +
    `${installedSeeded ? 2 : 0} installed packs, platform DB ${platformDbPath})`,
);

// Stay resident: Playwright tears the whole process group down.
setInterval(() => {}, 1 << 30);
