// Tests for collector repo gates: pure decision + execution helpers.
// Run: node --test scripts/test-collector-gates.mjs

import { describe, test } from "node:test";
import assert from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectorGatePlan, runCollectorGates, isCode, touchesLocales } from "./lib/collector-gates.mjs";
import { commitDelivery } from "./tide-run-backlog.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FIXTURES = {
  // Code files that should trigger biome
  codeFiles: [
    "scripts/tide-run-backlog.mjs",
    "web/src/components/Button.tsx",
    "packages/facet-components/src/data-table.tsx",
    "server.js",
    "server/api.js",
    "lib/utils.mjs",
    "gateway/handler.ts",
    "app/src/page.jsx",
    "agent-runner/main.mjs",
    "task-engine.js",
    "cron.js",
    "db.js",
    "pack-store.js",
    "dsh-bridge.js",
    "scripts/test-something.mjs",
    "e2e/test.spec.js",
    "test/unit.test.mjs",
    "facet/web/src/MyView.tsx",
    "electron/main.js",
    "miniapp/src/page.js",
    "app/index.js",
  ],
  // Non-code files (docs, config, etc.) that should NOT trigger biome
  nonCodeFiles: [
    "README.md",
    "CHANGELOG.md",
    "docs/guide.md",
    "biome.json",
    "package.json",
    "tsconfig.json",
    ".gitignore",
    "web/public/favicon.ico",
    "openspec/changes/foo/proposal.md",
    "openspec/changes/foo/tasks.yaml",
  ],
  // Locale files that should trigger check-locales
  localeFiles: [
    "web/src/locales/en/common.json",
    "web/src/locales/zh-CN/common.json",
    "app/src/i18n/en.json",
    "app/src/i18n/zh-CN.json",
  ],
  // Files near but not in locale trees (in parent dirs, not under locale dirs)
  nearLocaleFiles: [
    "web/src/locale-config.ts",
    "web/src/locale-utils.ts",
    "app/src/i18n-config.ts",
    "web/src/locales.ts",
  ],
};

describe("collectorGatePlan", () => {
  test("returns biomeFiles for code files, locales=false", () => {
    const result = collectorGatePlan({ files: FIXTURES.codeFiles, hasBiome: true });
    assert.ok(result.biomeFiles.length > 0, "should have biome files");
    assert.strictEqual(result.locales, false, "no locale files in the set");
    // Every returned file should pass isCode
    for (const f of result.biomeFiles) {
      assert.ok(isCode(f), `${f} should pass isCode`);
    }
  });

  test("returns locales=true when locale files present", () => {
    const files = [...FIXTURES.codeFiles.slice(0, 2), ...FIXTURES.localeFiles];
    const result = collectorGatePlan({ files, hasBiome: true });
    assert.ok(result.biomeFiles.length > 0);
    assert.strictEqual(result.locales, true, "should detect locale files");
  });

  test("returns empty biomeFiles and locales=false for pure docs", () => {
    const result = collectorGatePlan({ files: FIXTURES.nonCodeFiles, hasBiome: true });
    assert.strictEqual(result.biomeFiles.length, 0, "no code files → empty biomeFiles");
    assert.strictEqual(result.locales, false, "no locale files → locales=false");
  });

  test("hasBiome flag does not affect returned biomeFiles list", () => {
    const withBiome = collectorGatePlan({ files: FIXTURES.codeFiles.slice(0, 3), hasBiome: true });
    const withoutBiome = collectorGatePlan({ files: FIXTURES.codeFiles.slice(0, 3), hasBiome: false });
    assert.deepStrictEqual(withBiome.biomeFiles, withoutBiome.biomeFiles);
    // The caller uses hasBiome for logging; lint-changed.mjs itself exits 1 if biome missing
  });

  test("files in web/src/locales/ and app/src/i18n/ trigger locales gate", () => {
    for (const f of FIXTURES.localeFiles) {
      const result = collectorGatePlan({ files: [f], hasBiome: true });
      assert.strictEqual(result.locales, true, `${f} should trigger locales`);
    }
  });

  test("files near locale trees do NOT trigger locales gate", () => {
    for (const f of FIXTURES.nearLocaleFiles) {
      const result = collectorGatePlan({ files: [f], hasBiome: true });
      assert.strictEqual(result.locales, false, `${f} should NOT trigger locales`);
    }
  });

  test("mixed code + locale files returns both", () => {
    const files = ["scripts/foo.mjs", "web/src/locales/en/common.json"];
    const result = collectorGatePlan({ files, hasBiome: true });
    assert.strictEqual(result.biomeFiles.length, 1);
    assert.strictEqual(result.biomeFiles[0], "scripts/foo.mjs");
    assert.strictEqual(result.locales, true);
  });
});

describe("isCode (sync with lint-changed.mjs:31-32,137-142)", () => {
  for (const f of FIXTURES.codeFiles) {
    test(`isCode(${f}) === true`, () => {
      assert.ok(isCode(f), `${f} should be recognized as code`);
    });
  }
  for (const f of FIXTURES.nonCodeFiles) {
    test(`isCode(${f}) === false`, () => {
      assert.strictEqual(isCode(f), false, `${f} should NOT be recognized as code`);
    });
  }
});

// ── 口径漂移守卫（Requirement「仓库门决策为无副作用的可测试纯函数」的 MUST）───
// 规格要求模块里的代码口径「与 scripts/lint-changed.mjs:31-32,137-142 同步」，
// 模块头注释也只能把这件事写在注释里——注释不会红。所以这里把真门的源码读进来，
// 用**它自己的**字面量与**它自己的** `isCode` 函数体重建判据，再拿本仓
// `git ls-files` 的真实文件表逐条对拍：任一处口径（CODE_PATH / CODE_EXT /
// `scripts|e2e|test/` 前缀）漂移，红的就是这里，而不是先在 collector 里静默漏判
// 一整批文件。判据自身也带非空洞断言——语料必须真的分成两类、前缀分支必须被
// e2e/test 的真文件覆盖，否则「全 false 也绿」会把这条守卫变成摆设。
describe("isCode 口径对拍（源=scripts/lint-changed.mjs，语料=本仓 git ls-files）", () => {
  const LINT_CHANGED_SRC_PATH = path.join(REPO_ROOT, "scripts", "lint-changed.mjs");
  const MIRROR_SRC_PATH = path.join(REPO_ROOT, "scripts", "lib", "collector-gates.mjs");
  const lintSrc = readFileSync(LINT_CHANGED_SRC_PATH, "utf8");
  const mirrorSrc = readFileSync(MIRROR_SRC_PATH, "utf8");

  const literal = (src, name, where) => {
    const pattern = new RegExp(`(?:export\\s+)?const\\s+${name}\\s*=\\s*(\\/[^\\n]*?\\/)[a-z]*;`);
    const m = src.match(pattern);
    assert.ok(m, `${name} 未能从 ${where} 取出（改名/改写形态了？同步本测试与两个模块）`);
    return m[1];
  };
  const isCodeBody = (src, where) => {
    const m = src.match(/function isCode\(rel\) \{([\s\S]*?)\n\}/);
    assert.ok(m, `isCode 函数体未能从 ${where} 取出（签名改了？同步本测试）`);
    return m[1];
  };

  const lintCodePath = literal(lintSrc, "CODE_PATH", "scripts/lint-changed.mjs");
  const lintCodeExt = literal(lintSrc, "CODE_EXT", "scripts/lint-changed.mjs");
  // 真门的判据：字面量 + 函数体都取自它自己，只在 `rel` 上求值。
  const lintIsCode = new Function(
    "rel",
    `const CODE_PATH = ${lintCodePath};\nconst CODE_EXT = ${lintCodeExt};\n${isCodeBody(lintSrc, "scripts/lint-changed.mjs")}`,
  );

  test("CODE_PATH / CODE_EXT 字面量与真门逐字相同", () => {
    assert.strictEqual(
      literal(mirrorSrc, "CODE_PATH", "scripts/lib/collector-gates.mjs"),
      lintCodePath,
      "CODE_PATH 已漂移（同步源：scripts/lint-changed.mjs:31）",
    );
    assert.strictEqual(
      literal(mirrorSrc, "CODE_EXT", "scripts/lib/collector-gates.mjs"),
      lintCodeExt,
      "CODE_EXT 已漂移（同步源：scripts/lint-changed.mjs:32）",
    );
  });

  test("本仓每个 tracked 文件：两个判据同结论（语料非空洞）", () => {
    const files = execFileSync("git", ["-C", REPO_ROOT, "ls-files", "-z"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter(Boolean);
    assert.ok(files.length > 1000, `语料过小（${files.length} 个 tracked 文件）——对拍没有说服力`);
    const mismatched = files.filter((f) => lintIsCode(f) !== isCode(f));
    assert.deepStrictEqual(
      mismatched.slice(0, 20),
      [],
      `${mismatched.length} 个文件两个判据结论不同（上面最多 20 个）`,
    );
    // 非空洞 1：语料必须两类都有，否则「全 false 也绿」。
    const code = files.filter((f) => isCode(f));
    assert.ok(code.length > 100, `代码文件太少（${code.length}）——没覆盖到真判据`);
    assert.ok(files.length - code.length > 100, `非代码文件太少（${files.length - code.length}）——没覆盖到排除分支`);
    // 非空洞 2：`^(scripts|e2e|test)/` 那条前缀分支只能由 CODE_PATH 之外的同扩展名
    // 文件触发（e2e/、test/ 都不在 CODE_PATH 里）——语料里没有它们，这一条就没被判过。
    assert.ok(
      code.some((f) => f.startsWith("e2e/") || f.startsWith("test/")),
      "语料里没有 e2e/ 或 test/ 下的代码文件——前缀规则那条分支没被对拍覆盖",
    );
  });
});

describe("touchesLocales", () => {
  test("returns true for locale files", () => {
    assert.ok(touchesLocales(FIXTURES.localeFiles));
    assert.ok(touchesLocales(["web/src/locales/en/common.json"]));
    assert.ok(touchesLocales(["app/src/i18n/en.json"]));
  });

  test("returns false for non-locale files", () => {
    assert.strictEqual(touchesLocales(FIXTURES.codeFiles), false);
    assert.strictEqual(touchesLocales(FIXTURES.nonCodeFiles), false);
    assert.strictEqual(touchesLocales(FIXTURES.nearLocaleFiles), false);
  });
});

describe("runCollectorGates (with mocked exec)", () => {
  test("ok=true when biomeFiles empty and locales=false (no gates to run)", async () => {
    const exec = () => { throw new Error("should not be called"); };
    const result = await runCollectorGates({
      cwd: "/tmp/fake",
      exists: () => true,
      biomeFiles: [],
      locales: false,
      exec,
    });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.output, "");
  });

  test("runs lint-changed.mjs when biomeFiles provided", async () => {
    let called = false;
    const exec = (cmd, args) => {
      called = true;
      assert.strictEqual(cmd, "node");
      assert.ok(args[0].endsWith("lint-changed.mjs"));
      assert.strictEqual(args[1], "--files");
      // lint-changed.mjs splits ONE argv item itself; two files here must stay
      // one joined argument or only the first file gets linted.
      assert.deepStrictEqual(args.slice(2), ["scripts/foo.mjs web/src/bar.ts"]);
      return "lint ok";
    };
    const result = await runCollectorGates({
      cwd: "/tmp/fake",
      exists: () => true,
      biomeFiles: ["scripts/foo.mjs", "web/src/bar.ts"],
      locales: false,
      exec,
    });
    assert.ok(called, "lint-changed should be invoked");
    assert.strictEqual(result.ok, true);
  });

  test("runs check-locales.js when locales=true", async () => {
    let localeRan = false;
    const exec = (_cmd, args) => {
      if (args[0].endsWith("check-locales.js")) {
        localeRan = true;
        return "locales ok";
      }
      return "lint ok";
    };
    const result = await runCollectorGates({
      cwd: "/tmp/fake",
      exists: () => true,
      biomeFiles: ["scripts/foo.mjs"],
      locales: true,
      exec,
    });
    assert.ok(localeRan, "check-locales should be invoked");
    assert.strictEqual(result.ok, true);
  });

  test("returns ok=false and code when lint-changed fails", async () => {
    const exec = () => {
      const err = new Error("lint failed");
      err.status = 1;
      err.stdout = "some lint error";
      throw err;
    };
    const result = await runCollectorGates({
      cwd: "/tmp/fake",
      exists: () => true,
      biomeFiles: ["scripts/foo.mjs"],
      locales: false,
      exec,
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 1);
    assert.ok(result.output.includes("lint error"));
    assert.match(result.failedCommand, /lint-changed\.mjs --files/);
  });

  test("shows stderr when execFileSync leaves stdout empty", () => {
    const exec = () => {
      const err = new Error("lint failed");
      err.status = 1;
      err.stderr = "biome binary missing";
      throw err;
    };
    const result = runCollectorGates({
      cwd: "/tmp/fake",
      exists: () => true,
      biomeFiles: ["scripts/foo.mjs"],
      locales: false,
      exec,
    });
    assert.strictEqual(result.ok, false);
    assert.ok(result.output.includes("biome binary missing"));
  });

  test("returns ok=false when check-locales fails", async () => {
    const exec = (_cmd, args) => {
      if (args[0].endsWith("check-locales.js")) {
        const err = new Error("locale drift");
        err.status = 1;
        err.stdout = "missing key foo.bar";
        throw err;
      }
      return "lint ok";
    };
    const result = await runCollectorGates({
      cwd: "/tmp/fake",
      exists: () => true,
      biomeFiles: ["scripts/foo.mjs"],
      locales: true,
      exec,
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 1);
    assert.ok(result.output.includes("missing key"));
  });

  test("does not run check-locales if lint-changed already failed", async () => {
    let localeRan = false;
    const exec = (_cmd, args) => {
      if (args[0].endsWith("lint-changed.mjs")) {
        const err = new Error("lint failed");
        err.status = 1;
        throw err;
      }
      if (args[0].endsWith("check-locales.js")) {
        localeRan = true;
        return "locales ok";
      }
      return "";
    };
    const result = await runCollectorGates({
      cwd: "/tmp/fake",
      exists: () => true,
      biomeFiles: ["scripts/foo.mjs"],
      locales: true,
      exec,
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(localeRan, false, "locales should not run after lint failure");
  });

  test("uses cwd for both commands", async () => {
    const seenCwds = [];
    const exec = (_cmd, _args, opts) => {
      seenCwds.push(opts.cwd);
      return "ok";
    };
    await runCollectorGates({
      cwd: "/custom/worktree",
      exists: () => true,
      biomeFiles: ["scripts/foo.mjs"],
      locales: true,
      exec,
    });
    for (const cwd of seenCwds) {
      assert.strictEqual(cwd, "/custom/worktree");
    }
  });

  test("passes the 120s timeout to both child processes (design D3)", async () => {
    const seenTimeouts = [];
    const exec = (_cmd, _args, opts) => {
      seenTimeouts.push(opts.timeout);
      return "ok";
    };
    await runCollectorGates({
      cwd: "/tmp/fake",
      exists: () => true,
      biomeFiles: ["scripts/foo.mjs"],
      locales: true,
      exec,
    });
    assert.deepStrictEqual(seenTimeouts, [120000, 120000]);
  });

  test("inherited SKIP_LINT_HOOK is scrubbed from both gate children", async () => {
    const seenEnvs = [];
    const exec = (_cmd, _args, opts) => { seenEnvs.push(opts.env); return "ok"; };
    const previous = process.env.SKIP_LINT_HOOK;
    process.env.SKIP_LINT_HOOK = "1";
    try {
      await runCollectorGates({
        cwd: "/tmp/fake",
      exists: () => true,
        biomeFiles: ["scripts/foo.mjs"],
        locales: true,
        exec,
      });
    } finally {
      if (previous === undefined) delete process.env.SKIP_LINT_HOOK;
      else process.env.SKIP_LINT_HOOK = previous;
    }
    assert.strictEqual(seenEnvs.length, 2, "both gate commands must run");
    for (const env of seenEnvs) {
      assert.strictEqual(env?.SKIP_LINT_HOOK, undefined, "lint-changed.mjs:153 bypass must not reach the child");
      assert.strictEqual(env?.PATH, process.env.PATH, "scrubbing the bypass must not strip the rest of the env");
    }
  });
  test("repo without lint-changed.mjs: gate not_applicable, no spawn, not a red gate", () => {
    // fd-zhengxin 等非 paas 接入仓没有 scripts/lint-changed.mjs。旧行为直接 node
    // 缺失路径 → MODULE_NOT_FOUND → repo_gate_failed，实施卡交付留在工作树但卡已 done。
    let called = false;
    const exec = () => { called = true; return ""; };
    const result = runCollectorGates({
      cwd: "/tmp/fd-zhengxin-like",
      biomeFiles: ["web/src/pages/Workbench.tsx"],
      locales: false,
      exec,
      exists: () => false,
    });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.code, 0);
    assert.strictEqual(called, false, "缺脚本不得 spawn node");
    assert.ok(result.notApplicable?.some((x) => x.includes("lint-changed.mjs")), "必须显式记 not_applicable");
  });
});

// The pure helpers above prove the decision; these prove commitDelivery itself
// actually runs them before git add (verification chain must reach the judge).
function fakeDeliveryExec({ files, lintFails = false, localesFails = false, conflicted = false, mergeHead = false }) {
  const calls = [];
  const exec = (cmd, args) => {
    calls.push({ cmd, args: [...args] });
    const line = args.join(" ");
    if (cmd === "git" && line.includes("symbolic-ref")) return "refs/heads/main\n";
    if (cmd === "git" && line.includes("status")) return files.map((f) => `?? ${f}`).join("\0") + "\0";
    // A normal (non-merge) worktree: MERGE_HEAD does not resolve, so git exits 1.
    // execFileSync throws there — the fixture has to throw too, else commitDelivery
    // would take the "mid-merge" branch and conclude a merge that does not exist.
    if (cmd === "git" && line.includes("--verify") && line.includes("MERGE_HEAD")) {
      if (!mergeHead) {
        const err = new Error("fatal: Needed a single revision");
        err.status = 1;
        throw err;
      }
      return "30aa1f0\n";
    }
    if (cmd === "git" && line.includes("--diff-filter=U")) return conflicted ? "lib/allowed.js\0" : "";
    if (cmd === "git" && line.includes("diff --cached")) return files.join("\0") + "\0";
    if (cmd === "git" && line.includes("rev-parse")) return "abc1234\n";
    if (cmd === "node" && line.includes("lint-changed.mjs")) {
      if (lintFails) {
        const err = new Error("lint failed");
        err.status = 1;
        err.stderr = "lint violation in scripts/second.mjs";
        throw err;
      }
      return "lint ok";
    }
    if (cmd === "node" && line.includes("check-locales.js")) {
      if (localesFails) {
        const err = new Error("locales failed");
        err.status = 1;
        err.stderr = "locale drift";
        throw err;
      }
      return "locales ok";
    }
    return "";
  };
  return { exec, calls };
}

const PASS_GATE = { verdict: "pass" };

describe("commitDelivery repo gates", () => {
  test("lint failure blocks commit: no git add / git commit, reason named", () => {
    const files = ["scripts/first.mjs", "server/api.js", "README.md"];
    const { exec, calls } = fakeDeliveryExec({ files, lintFails: true });
    const result = commitDelivery({
      cwd: "/tmp/fake-worktree",
      exists: () => true,
      whitelist: files,
      gate: PASS_GATE,
      exec,
    });
    assert.strictEqual(result.committed, false);
    assert.strictEqual(result.reason, "repo_gate_failed");
    assert.match(result.gateCommand, /lint-changed\.mjs --files/);
    assert.ok(result.gateOutput.includes("lint violation in scripts/second.mjs"));
    const lint = calls.find((c) => c.cmd === "node" && c.args.join(" ").includes("lint-changed.mjs"));
    assert.ok(lint, "lint gate must run");
    assert.deepStrictEqual(lint.args.slice(-1), ["scripts/first.mjs server/api.js"]);
    assert.strictEqual(calls.some((c) => c.cmd === "git" && c.args.includes("add")), false);
    assert.strictEqual(calls.some((c) => c.cmd === "git" && c.args.includes("commit")), false);
  });

  test("clean code + locale delivery runs both gates then commits", () => {
    const files = ["scripts/first.mjs", "web/src/locales/en/common.json"];
    const { exec, calls } = fakeDeliveryExec({ files });
    const result = commitDelivery({ cwd: "/tmp/fake-worktree", whitelist: files, gate: PASS_GATE, exec, exists: () => true });
    assert.strictEqual(result.committed, true);
    assert.strictEqual(result.sha, "abc1234");
    assert.strictEqual(calls.some((c) => c.cmd === "node" && c.args.join(" ").includes("lint-changed.mjs")), true);
    assert.strictEqual(calls.some((c) => c.cmd === "node" && c.args.join(" ").includes("check-locales.js")), true);
    assert.strictEqual(calls.some((c) => c.cmd === "git" && c.args.includes("commit")), true);
  });

  test("locale failure blocks commit", () => {
    const files = ["web/src/locales/en/common.json"];
    const { exec, calls } = fakeDeliveryExec({ files, localesFails: true });
    const result = commitDelivery({ cwd: "/tmp/fake-worktree", whitelist: files, gate: PASS_GATE, exec, exists: () => true });
    assert.strictEqual(result.committed, false);
    assert.strictEqual(result.reason, "repo_gate_failed");
    assert.match(result.gateCommand, /check-locales\.js/);
    assert.ok(result.gateOutput.includes("locale drift"));
    assert.strictEqual(calls.some((c) => c.cmd === "git" && c.args.includes("add")), false);
  });

  test("code delivery in repo without lint-changed script commits (no false repo_gate_failed)", () => {
    const files = ["web/src/pages/SentinelFacetComponents.tsx"];
    const { exec, calls } = fakeDeliveryExec({ files });
    const result = commitDelivery({
      cwd: "/tmp/fd-zhengxin-like",
      whitelist: files,
      gate: PASS_GATE,
      exec,
      exists: () => false,
    });
    assert.strictEqual(result.committed, true, JSON.stringify(result));
    assert.strictEqual(calls.some((c) => c.cmd === "node"), false, "missing lint script must not spawn node");
    assert.strictEqual(calls.some((c) => c.cmd === "git" && c.args.includes("commit")), true);
  });

  test("pure docs delivery runs no gate (negative control)", () => {
    const files = ["openspec/changes/x/proposal.md", "README.md"];
    const { exec, calls } = fakeDeliveryExec({ files });
    const result = commitDelivery({ cwd: "/tmp/fake-worktree", whitelist: files, gate: PASS_GATE, exec, exists: () => true });
    assert.strictEqual(result.committed, true);
    assert.strictEqual(calls.some((c) => c.cmd === "node"), false);
    assert.strictEqual(calls.some((c) => c.cmd === "git" && c.args.includes("commit")), true);
  });

  // 门的站位不是「函数第一行」而是「add 之前」：merge 态里 index 冲突时任何
  // add/partial commit 都非法，判 merge_conflicts_unresolved 是唯一诚实答复
  // （scripts/test-tide-commit-during-merge.mjs:94 判这条）。门若抢先跑，那个
  // 真实病历的答复会被 tombstone 成 repo_gate_failed。
  test("mid-merge with unresolved conflicts: merge verdict wins, gate never runs", () => {
    const files = ["lib/allowed.js"];
    const { exec, calls } = fakeDeliveryExec({ files, conflicted: true, mergeHead: true });
    const result = commitDelivery({ cwd: "/tmp/fake-worktree", whitelist: files, gate: PASS_GATE, exec, exists: () => true });
    assert.strictEqual(result.committed, false);
    assert.strictEqual(result.reason, "merge_conflicts_unresolved");
    assert.strictEqual(calls.some((c) => c.cmd === "node"), false);
    assert.strictEqual(calls.some((c) => c.cmd === "git" && c.args.includes("add")), false);
  });
});

// ── Real-process evidence ────────────────────────────────────────────────────
// Everything above injects a fake exec, so it asserts OUR belief about the
// child's argv contract. That belief is the whole risk here:
// `lint-changed.mjs:104-111` reads `--files` as ONE argv item and splits it
// itself — leaking the list into separate argv items judges only the first file
// and still looks green. So these cases spawn the REAL lint-changed.mjs with the
// REAL biome binary in a throwaway tree.
//
// The decisive case is the pair (clean first, violating second): it can only go
// red if the second file was actually judged. A mock cannot tell the difference;
// this can.
const REAL_BIOME = path.join(REPO_ROOT, "node_modules", ".bin", "biome");
const REAL_LINT_CHANGED = path.join(REPO_ROOT, "scripts", "lint-changed.mjs");

// Pinned to a single rule with the formatter off, so the fixture cannot drift
// with biome's defaults: clean.mjs is clean by construction, bad.mjs trips
// exactly one rule on purpose.
const PROBE_BIOME_JSON = {
  linter: { rules: { recommended: false, correctness: { noUnusedVariables: "error" } } },
  formatter: { enabled: false },
  assist: { enabled: false },
};

function realGateTree({ withBiome = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "collector-gates-real-"));
  mkdirSync(path.join(dir, "scripts"), { recursive: true });
  writeFileSync(path.join(dir, "biome.json"), `${JSON.stringify(PROBE_BIOME_JSON)}\n`);
  // ESM follows the symlink to the real file, so its `../lib/temp-registry.mjs`
  // import resolves in the repo while `--files`/biome resolve against `cwd`.
  symlinkSync(REAL_LINT_CHANGED, path.join(dir, "scripts", "lint-changed.mjs"));
  writeFileSync(path.join(dir, "scripts", "clean.mjs"), "export function f() {\n\treturn 1;\n}\n");
  writeFileSync(path.join(dir, "scripts", "bad.mjs"), "export function g() {\n\tconst unused = 1;\n\treturn 0;\n}\n");
  if (withBiome) {
    mkdirSync(path.join(dir, "node_modules", ".bin"), { recursive: true });
    symlinkSync(REAL_BIOME, path.join(dir, "node_modules", ".bin", "biome"));
  }
  return dir;
}

function withRealGateTree(opts, fn) {
  const dir = realGateTree(opts);
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("runCollectorGates (real process: lint-changed.mjs + biome)", () => {
  test("real clean file passes (exit 0)", () => {
    withRealGateTree({}, (cwd) => {
      const result = runCollectorGates({
        cwd,
        biomeFiles: ["scripts/clean.mjs"],
        locales: false,
        exec: execFileSync,
      });
      assert.strictEqual(result.ok, true, `expected green, got: ${result.output}`);
      assert.strictEqual(result.code, 0);
    });
  });

  test("real second file is judged: clean+violating pair reds (proves the joined --files list)", (t) => {
    if (!existsSync(REAL_BIOME)) {
      t.skip(`no biome at ${REAL_BIOME} (node_modules not installed)`);
      return;
    }
    withRealGateTree({}, (cwd) => {
      const result = runCollectorGates({
        cwd,
        // clean.mjs FIRST: a broken list that only honours argv[i+1] would judge
        // clean.mjs alone and come back green.
        biomeFiles: ["scripts/clean.mjs", "scripts/bad.mjs"],
        locales: false,
        exec: execFileSync,
      });
      assert.strictEqual(result.ok, false, `pair must be red, got: ${result.output}`);
      assert.strictEqual(result.code, 1);
      assert.match(result.output, /scripts\/bad\.mjs/);
      assert.match(result.failedCommand, /lint-changed\.mjs --files .*scripts\/bad\.mjs/);
    });
  });

  test("real missing biome fails loudly instead of passing silently", () => {
    withRealGateTree({ withBiome: false }, (cwd) => {
      const result = runCollectorGates({
        cwd,
        biomeFiles: ["scripts/clean.mjs"],
        locales: false,
        exec: execFileSync,
      });
      assert.strictEqual(result.ok, false, "absent biome MUST NOT be a silent pass");
      assert.notStrictEqual(result.code, 0);
      assert.match(result.output, /biome/i);
    });
  });

  test("real gate still judges under inherited SKIP_LINT_HOOK=1", (t) => {
    if (!existsSync(REAL_BIOME)) {
      t.skip(`no biome at ${REAL_BIOME} (node_modules not installed)`);
      return;
    }
    const previous = process.env.SKIP_LINT_HOOK;
    process.env.SKIP_LINT_HOOK = "1";
    try {
      withRealGateTree({}, (cwd) => {
        const result = runCollectorGates({
          cwd,
          biomeFiles: ["scripts/bad.mjs"],
          locales: false,
          exec: execFileSync,
        });
        assert.strictEqual(result.ok, false, "inherited SKIP_LINT_HOOK must not silently pass the collector gate");
        assert.match(result.output, /scripts\/bad\.mjs/);
      });
    } finally {
      if (previous === undefined) delete process.env.SKIP_LINT_HOOK;
      else process.env.SKIP_LINT_HOOK = previous;
    }
  });
});
