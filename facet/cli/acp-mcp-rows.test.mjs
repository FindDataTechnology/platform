// openspec: add-doubao-mcp-parity — the harness → MCP transport selector.
// Run: node --test facet/cli/acp-mcp-rows.test.mjs
//
// `rows` below are literal copies of what `acpPackMcpServers` (facet.js) emits
// for a pack ref with an endpoint and a wgk- key: {type:"http", name, url,
// headers:[{name:"Authorization", value:"Bearer <key>"}]}. That shape is pinned
// by facet/cli/acp-pack-context.test.mjs; importing facet.js here would drag in
// the whole CLI for no extra coverage.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { harnessMcpTransport, mcpRowsForHarness } from "./acp-mcp-rows.mjs";

const BRIDGE = { available: true, command: "/opt/homebrew/bin/node", script: "/repo/facet/cli/http-mcp-stdio-bridge.mjs" };

const legalRow = {
  type: "http",
  name: "legal",
  url: "https://mcp.example/x",
  headers: [{ name: "Authorization", value: "Bearer wgk-x" }],
};
const dataRow = {
  type: "http",
  name: "data",
  url: "https://mcp.example/data",
  headers: [{ name: "Authorization", value: "Bearer wgk-x" }],
};

test("transport table: claude/acp/codex http, doubao stdio, anything else unknown", () => {
  assert.equal(harnessMcpTransport("claude"), "http");
  assert.equal(harnessMcpTransport("acp"), "http");
  assert.equal(harnessMcpTransport("codex"), "http", "codex-acp 0.16.0 accepts http rows (add-acp-obligation-mcp)");
  assert.equal(harnessMcpTransport("doubao"), "stdio");
  assert.equal(harnessMcpTransport("  Doubao "), "stdio", "normalized before lookup");
  assert.equal(harnessMcpTransport("some-new-agent"), "unknown");
  assert.equal(harnessMcpTransport(undefined), "unknown");
});

test("http harness: rows pass through deep-equal, no stdio fields grow (negative control)", () => {
  const out = mcpRowsForHarness({ harness: "claude", rows: [legalRow, dataRow], declared: 2 });
  assert.equal(out.mode, "http");
  assert.equal(out.unresolved, 0);
  assert.equal(out.reason, undefined);
  assert.deepEqual(out.rows, [legalRow, dataRow], "byte-for-byte the same rows");
  assert.equal(JSON.stringify(out.rows), JSON.stringify([legalRow, dataRow]), "serialization is unchanged too");
  for (const row of out.rows) {
    assert.equal(row.type, "http");
    assert.equal("command" in row, false, "no bridge command on http rows");
    assert.equal("args" in row, false, "no bridge args on http rows");
  }
});

test("http harness reports entries the upstream assembler skipped (review 2.1 §3)", () => {
  // 3 declared, 1 survived the upstream assembler (the other two were
  // builtin-local / had no endpoint): the skips must not read as zero.
  const skipped = mcpRowsForHarness({ harness: "claude", rows: [legalRow], declared: 3 });
  assert.equal(skipped.mode, "http");
  assert.deepEqual(skipped.rows, [legalRow], "the wire rows are still untouched");
  assert.equal(skipped.unresolved, 2, "declared-but-not-on-the-wire is reported, not zeroed");

  // No declaration given -> nothing to report; rows alone can never invent a skip.
  const undeclared = mcpRowsForHarness({ harness: "acp", rows: [legalRow] });
  assert.equal(undeclared.unresolved, 0);

  // A caller undercounting never yields a negative or a dropped row.
  const under = mcpRowsForHarness({ harness: "claude", rows: [legalRow, dataRow], declared: 1 });
  assert.equal(under.unresolved, 0);
  assert.equal(under.rows.length, 2);
});

test("http harness never needs a bridge (negative control: no bridge present)", () => {
  const out = mcpRowsForHarness({ harness: "acp", rows: [legalRow], declared: 1 });
  assert.equal(out.mode, "http");
  assert.deepEqual(out.rows, [legalRow]);
});

test("stdio: one row per input row, same name/url, headers preserved as --header args", () => {
  const out = mcpRowsForHarness({ harness: "doubao", rows: [legalRow, dataRow], bridge: BRIDGE, declared: 2 });
  assert.equal(out.mode, "stdio");
  assert.equal(out.rows.length, 2, "same batch, no row dropped");
  assert.equal(out.unresolved, 0);
  assert.deepEqual(out.rows[0], {
    type: "stdio",
    name: "legal",
    command: BRIDGE.command,
    args: [BRIDGE.script, "--url", "https://mcp.example/x", "--header", "Authorization: Bearer wgk-x"],
    // doubao schema 必填（缺则 session/new 直接 -32602）；空数组够用：绝对 node +
    // 绝对脚本路径 + 头走 argv，桥不依赖任何环境变量（doubao helper 会清空 env）。
    env: [],
  });
  assert.equal(out.rows[1].name, "data");
  assert.ok(out.rows[1].args.includes("https://mcp.example/data"), "second row hits its own endpoint");
  assert.equal(new Set(out.rows.map((r) => r.args[r.args.indexOf("--url") + 1])).size, 2, "two distinct endpoints");
});

test("stdio: missing token is not a failure and adds no Authorization header (negative control)", () => {
  const row = { type: "http", name: "legal", url: "https://mcp.example/x", headers: [] };
  const out = mcpRowsForHarness({ harness: "doubao", rows: [row], bridge: BRIDGE, declared: 1 });
  assert.equal(out.mode, "stdio");
  assert.notEqual(out.mode, "unavailable");
  assert.deepEqual(out.rows[0].args, [BRIDGE.script, "--url", "https://mcp.example/x"]);
  assert.equal(out.rows[0].args.includes("--header"), false);
});

test("stdio: non-Bearer Authorization is forwarded verbatim as a header (not dropped)", () => {
  const row = { type: "http", name: "legal", url: "https://mcp.example/x", headers: [{ name: "Authorization", value: "Basic abc" }] };
  const out = mcpRowsForHarness({ harness: "doubao", rows: [row], bridge: BRIDGE, declared: 1 });
  assert.equal(out.mode, "stdio");
  assert.deepEqual(out.rows[0].args.slice(-2), ["--header", "Authorization: Basic abc"]);
});

test("stdio: bridge without an absolute script path -> no-bridge-script, no rows (negative control)", () => {
  for (const bridge of [
    { available: true, command: "/opt/homebrew/bin/node" },
    { available: true, command: "/opt/homebrew/bin/node", script: "  " },
    { available: true, command: "/opt/homebrew/bin/node", script: "facet/cli/http-mcp-stdio-bridge.mjs" },
  ]) {
    const out = mcpRowsForHarness({ harness: "doubao", rows: [legalRow], bridge, declared: 1 });
    assert.equal(out.mode, "unavailable", JSON.stringify(bridge));
    assert.equal(out.reason, "no-bridge-script", JSON.stringify(bridge));
    assert.deepEqual(out.rows, []);
  }
});

test("stdio: unavailable bridge -> mode unavailable, no rows (negative control)", () => {
  const out = mcpRowsForHarness({ harness: "doubao", rows: [legalRow], bridge: { available: false }, declared: 1 });
  assert.equal(out.mode, "unavailable");
  assert.equal(out.reason, "no-bridge-command");
  assert.deepEqual(out.rows, []);
});

test("stdio: missing / blank bridge command -> no-bridge-command", () => {
  for (const bridge of [undefined, null, {}, { available: true }, { available: true, command: "  " }]) {
    const out = mcpRowsForHarness({ harness: "doubao", rows: [legalRow], bridge, declared: 1 });
    assert.equal(out.mode, "unavailable", JSON.stringify(bridge));
    assert.equal(out.reason, "no-bridge-command", JSON.stringify(bridge));
  }
});

test("stdio: relative bridge command is refused, never downgraded to bare npx (negative control)", () => {
  const out = mcpRowsForHarness({ harness: "doubao", rows: [legalRow], bridge: { available: true, command: "npx" }, declared: 1 });
  assert.equal(out.mode, "unavailable");
  assert.equal(out.reason, "bridge-not-absolute");
  assert.deepEqual(out.rows, []);
  assert.equal(JSON.stringify(out).includes('"command":"npx"'), false, "bare npx never reaches a row");
});

test("unknown harness with rows: unavailable, http rows are not sent by default (negative control)", () => {
  const out = mcpRowsForHarness({ harness: "some-new-agent", rows: [legalRow], bridge: BRIDGE, declared: 1 });
  assert.equal(out.mode, "unavailable");
  assert.equal(out.reason, "unknown-harness");
  assert.deepEqual(out.rows, [], "does not guess which transport it accepts");
});

test("zero rows and no declaration: none/no-declared, no throw (negative control)", () => {
  for (const declared of [0, undefined]) {
    const out = mcpRowsForHarness({ harness: "doubao", rows: [], declared });
    assert.equal(out.mode, "none");
    assert.deepEqual(out.rows, []);
    assert.equal(out.unresolved, 0);
    assert.equal(out.reason, "no-declared");
  }
  assert.deepEqual(mcpRowsForHarness({}), { mode: "none", rows: [], unresolved: 0, reason: "no-declared" });
});

test("zero rows after every declaration was skipped upstream: none/no-endpoints with the count", () => {
  const out = mcpRowsForHarness({ harness: "doubao", rows: [], declared: 2 });
  assert.equal(out.mode, "none");
  assert.equal(out.reason, "no-endpoints");
  assert.equal(out.unresolved, 2, "reports how many were skipped; does not re-parse them");
  assert.deepEqual(out.rows, []);
  const wire = JSON.stringify(out);
  assert.equal(/https?:\/\//.test(wire), false, "no URL is invented");
  assert.equal(wire.includes("supergateway"), false, "no command is invented");
});

test("zero rows + no bridge is still none, not unavailable (nothing to bridge)", () => {
  const out = mcpRowsForHarness({ harness: "doubao", rows: [], declared: 2, bridge: { available: false } });
  assert.equal(out.mode, "none");
  assert.equal(out.reason, "no-endpoints");
  assert.notEqual(out.mode, "unavailable");
});

test("stdio: a row with no url is dropped but counted, never guessed (negative control)", () => {
  const nameless = { type: "http", name: "", url: "https://mcp.example/y", headers: [] };
  const urlless = { type: "http", name: "ghost", headers: [] };

  // declared omitted: the denominator must still come from the rows we were given,
  // otherwise a dropped row would vanish without any trace in `unresolved`.
  const partial = mcpRowsForHarness({ harness: "doubao", rows: [legalRow, urlless], bridge: BRIDGE });
  assert.equal(partial.mode, "stdio");
  assert.equal(partial.rows.length, 1, "only the resolvable row is bridged");
  assert.equal(partial.rows[0].name, "legal");
  assert.equal(partial.unresolved, 1, "the dropped row is reported, not silently lost");
  assert.equal(JSON.stringify(partial).includes("ghost"), false, "no invented endpoint for the dropped row");

  // Same accounting when the caller passed an explicit declaration count.
  const declared = mcpRowsForHarness({ harness: "doubao", rows: [legalRow, urlless], bridge: BRIDGE, declared: 2 });
  assert.equal(declared.unresolved, 1);

  // Every row unbridgeable -> honest none, still no guessed URL.
  const allDropped = mcpRowsForHarness({ harness: "doubao", rows: [nameless, urlless], bridge: BRIDGE, declared: 2 });
  assert.equal(allDropped.mode, "none");
  assert.equal(allDropped.reason, "no-endpoints");
  assert.equal(allDropped.unresolved, 2);
  assert.deepEqual(allDropped.rows, []);
});

test("stdio: upstream skips and unbridgeable rows stack into one honest denominator", () => {
  // declared=3, but only 2 rows reached us (one was builtin-local / had no
  // endpoint upstream) and one of those has no url -> exactly 1 row on the wire.
  // The skipped count must be 2, not 1 (rows we saw) and not 0 (dropped silently):
  // `Math.max(declared, rows.length)` is the only denominator that cannot flatter
  // the wiring statement.
  const urlless = { type: "http", name: "ghost", headers: [] };
  const out = mcpRowsForHarness({ harness: "doubao", rows: [legalRow, urlless], bridge: BRIDGE, declared: 3 });
  assert.equal(out.mode, "stdio");
  assert.equal(out.rows.length, 1);
  assert.equal(out.unresolved, 2, "one upstream skip + one unbridgeable row");
  assert.equal(JSON.stringify(out).includes("ghost"), false, "the unbridgeable row is counted, not invented");

  // Same arithmetic when the caller over-declares and every row bridges.
  const allBridge = mcpRowsForHarness({ harness: "doubao", rows: [legalRow, dataRow], bridge: BRIDGE, declared: 3 });
  assert.equal(allBridge.rows.length, 2);
  assert.equal(allBridge.unresolved, 1, "the third declared ref never made it upstream");
});

test("junk entries never throw and never become rows (negative control)", () => {
  const junk = [null, undefined, 42, "nope", {}, { name: "no-url" }, { url: 7 }];
  const stdio = mcpRowsForHarness({ harness: "doubao", rows: junk, bridge: BRIDGE, declared: junk.length });
  assert.equal(stdio.mode, "none", "nothing bridgeable, so an honest none");
  assert.equal(stdio.reason, "no-endpoints");
  assert.equal(stdio.unresolved, junk.length, "every junk entry is accounted for");
  assert.deepEqual(stdio.rows, []);

  const http = mcpRowsForHarness({ harness: "claude", rows: junk, declared: junk.length });
  assert.equal(http.mode, "http", "http path is a pass-through even for junk");
  assert.equal(http.rows.length, junk.length, "the selector does not edit upstream rows");
});

test("module stays pure: only node:path is imported, no IO / network / env reads", () => {
  const src = readFileSync(new URL("./acp-mcp-rows.mjs", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^import .*? from "([^"]+)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ["node:path"], "path helpers only — a second import is how a resolver would sneak in");
  for (const forbidden of [
    "node:fs",
    "node:child_process",
    "node:net",
    "node:http",
    "node:https",
    "process.env",
    "fetch(",
    "execSync",
    "spawn(",
    "readFile",
    "createRequire",
  ]) {
    assert.equal(src.includes(forbidden), false, `must not reference ${forbidden}`);
  }
});

test("tolerates non-array rows", () => {
  for (const rows of [undefined, null, "nope", 42, {}]) {
    const out = mcpRowsForHarness({ harness: "claude", rows });
    assert.equal(out.mode, "none");
    assert.deepEqual(out.rows, []);
  }
});

test("the token never leaks into name or command — only into the bridge --header argv", () => {
  const token = "wgk-SECRET-should-only-be-in-args";
  const row = { type: "http", name: "legal", url: "https://mcp.example/x", headers: [{ name: "Authorization", value: `Bearer ${token}` }] };
  const [out] = mcpRowsForHarness({ harness: "doubao", rows: [row], bridge: BRIDGE, declared: 1 }).rows;
  assert.equal(out.name.includes(token), false);
  assert.equal(out.command.includes(token), false);
  assert.equal(out.args.includes(`Authorization: Bearer ${token}`), true, "token rides the --header argv");
  assert.equal(JSON.stringify(out.env).includes(token), false, "env stays empty (doubao helper clears it anyway)");
});

test("it consumes rows only: raw declaration keys and a key argument change nothing (no second resolver)", () => {
  const base = mcpRowsForHarness({ harness: "doubao", rows: [legalRow], bridge: BRIDGE, declared: 1 });
  const withExtras = mcpRowsForHarness({
    harness: "doubao",
    rows: [legalRow],
    bridge: BRIDGE,
    declared: 1,
    // If this function re-resolved endpoints, these would produce rows of their own.
    servers: [{ registryName: "rogue", endpoint: "https://mcp.example/rogue" }],
    key: "wgk-other",
  });
  assert.deepEqual(withExtras, base, "output is a function of `rows` alone");
  assert.equal(JSON.stringify(withExtras.rows).includes("rogue"), false);
});

test("input rows are not mutated by mapping", () => {
  const before = JSON.stringify([legalRow]);
  mcpRowsForHarness({ harness: "doubao", rows: [legalRow], bridge: BRIDGE, declared: 1 });
  mcpRowsForHarness({ harness: "claude", rows: [legalRow], declared: 1 });
  assert.equal(JSON.stringify([legalRow]), before);
});

// ── add-acp-obligation-mcp: native stdio rows (知库 library) pass through ──
// The platform's library MCP is a native stdio server. ACP's McpServerStdio is
// the common subset every harness accepts, so it rides session/new as-is —
// never through supergateway, and never inside the pack's `declared` count.

const libraryRow = {
  type: "stdio",
  name: "library",
  command: "/opt/homebrew/bin/node",
  args: ["/repo/server/library-mcp.js"],
  env: [{ name: "PLATFORM_DATA_DIR", value: "/home/u/.facet/data" }], // absolute-ok: fixture literal, never resolved
};

const libraryWireRowV1 = (({ type: _type, ...rest }) => rest)(libraryRow);

test("obligations: http harness sends pack rows + native stdio rows in ACP v1 shape (no type) in one array", () => {
  const out = mcpRowsForHarness({ harness: "claude", rows: [legalRow], stdioRows: [libraryRow], declared: 1 });
  assert.equal(out.mode, "http");
  assert.deepEqual(out.rows, [legalRow, libraryWireRowV1]);
  assert.equal("type" in out.rows[1], false, "claude-agent-acp only accepts stdio rows WITHOUT type");
  assert.equal(out.unresolved, 0);
});

test("obligations: codex (http row + native stdio row) gets both, no bridge needed", () => {
  const out = mcpRowsForHarness({ harness: "codex", rows: [legalRow], stdioRows: [libraryRow], declared: 1, bridge: { available: false } });
  assert.equal(out.mode, "http");
  assert.deepEqual(out.rows, [legalRow, libraryWireRowV1]);
});

test("obligations: doubao bridges the http row and appends the native stdio row untouched", () => {
  const out = mcpRowsForHarness({ harness: "doubao", rows: [legalRow], stdioRows: [libraryRow], bridge: BRIDGE, declared: 1 });
  assert.equal(out.mode, "stdio");
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0].type, "stdio");
  assert.equal(out.rows[0].name, "legal");
  assert.equal(out.rows[0].command, BRIDGE.command);
  assert.deepEqual(out.rows[1], libraryRow, "native stdio row is sent byte-for-byte, not bridged");
  assert.equal(out.unresolved, 0);
});

test("obligations: declared counts pack refs only — an obligation row never hides a pack skip", () => {
  const out = mcpRowsForHarness({ harness: "doubao", rows: [legalRow], stdioRows: [libraryRow], bridge: BRIDGE, declared: 2 });
  assert.equal(out.mode, "stdio");
  assert.equal(out.rows.length, 2);
  assert.equal(out.unresolved, 1, "the one skipped pack ref is still reported");
});

test("obligations: stdio-only obligations (token missing, library present) need no bridge", () => {
  const out = mcpRowsForHarness({ harness: "doubao", rows: [], stdioRows: [libraryRow], bridge: { available: false }, declared: 0 });
  assert.equal(out.mode, "stdio");
  assert.deepEqual(out.rows, [libraryRow]);
  assert.equal(out.unresolved, 0);
});

test("obligations: a malformed native stdio row (no command) is dropped, never sent", () => {
  const out = mcpRowsForHarness({ harness: "claude", rows: [legalRow], stdioRows: [{ type: "stdio", name: "library" }, null], declared: 1 });
  assert.deepEqual(out.rows, [legalRow]);
});

test("obligations: unknown harness with only stdio rows is still unavailable (no guessing)", () => {
  const out = mcpRowsForHarness({ harness: "some-new-agent", rows: [], stdioRows: [libraryRow], declared: 0 });
  assert.equal(out.mode, "unavailable");
  assert.equal(out.reason, "unknown-harness");
  assert.deepEqual(out.rows, []);
});

test("tide ACP lane names map like their catalog harness (doubao-acp stdio / claude-acp http); cdp stays unknown", () => {
  assert.equal(harnessMcpTransport("doubao-acp"), "stdio");
  assert.equal(harnessMcpTransport("claude-acp"), "http");
  assert.equal(harnessMcpTransport("codex-acp"), "http");
  const bridged = mcpRowsForHarness({ harness: "doubao-acp", rows: [legalRow], bridge: BRIDGE, declared: 1 });
  assert.equal(bridged.mode, "stdio");
  assert.equal(bridged.rows.length, 1);
  assert.equal(bridged.rows[0].name, "legal");
  const http = mcpRowsForHarness({ harness: "claude-acp", rows: [legalRow], declared: 1 });
  assert.equal(http.mode, "http");
  assert.deepEqual(http.rows, [legalRow]);
  assert.equal(
    harnessMcpTransport("doubao-cdp"),
    "unknown",
    "the CDP bridge drops session/new mcpServers — never claim a transport for it",
  );
});

// 2026-12-31 win-xinru3 真机：doubao 2.41.1 的 stdio MCP helper 用「行 env 原样」
// 当子进程环境块，env: [] 在 Windows 上让 node.exe 起不来（state=FAILED /
// HELPER_UNAVAILABLE / session/new -32603）。调用方注入 stdioEnv 后，doubao 行的
// env 必须带上这些基础变量；http harness 的行不受影响。
const WIN_BASE_ENV = [
  { name: "SystemRoot", value: "C:\\Windows" },
  { name: "PATH", value: "C:\\facet\\node;C:\\Windows\\System32" },
];

test("doubao stdio rows merge injected base env (bridged http + native stdio), never on http harness", () => {
  const out = mcpRowsForHarness({
    harness: "doubao-acp",
    rows: [legalRow],
    stdioRows: [libraryRow],
    bridge: BRIDGE,
    stdioEnv: WIN_BASE_ENV,
    declared: 1,
  });
  assert.equal(out.mode, "stdio");
  const bridged = out.rows.find((r) => r.name === "legal");
  const native = out.rows.find((r) => r.name === libraryRow.name);
  assert.deepEqual(bridged.env, WIN_BASE_ENV, "bridged row carries base env on Windows");
  assert.equal(native.env.find((e) => e.name === "PATH").value, "C:\\facet\\node;C:\\Windows\\System32");
  assert.ok(native.env.some((e) => e.name === "PLATFORM_DATA_DIR"), "row's own env entries survive");

  const claude = mcpRowsForHarness({ harness: "claude-acp", rows: [legalRow], stdioRows: [libraryRow], stdioEnv: WIN_BASE_ENV, declared: 1 });
  assert.deepEqual(claude.rows[0], legalRow, "http transport rows stay untouched");
  assert.equal(JSON.stringify(claude.rows[1].env).includes("SystemRoot"), false, "http harness native row env not inflated");
});

test("row env wins over base env on name conflict; duplicate names are not emitted twice", () => {
  const row = { ...legalRow, name: "own", url: "https://mcp.example/own", env: undefined };
  const out = mcpRowsForHarness({
    harness: "doubao",
    rows: [row],
    stdioRows: [{ ...libraryRow, env: [{ name: "PATH", value: "/row/wins" }, { name: "PLATFORM_DATA_DIR", value: "/data" }] }],
    bridge: BRIDGE,
    stdioEnv: [{ name: "PATH", value: "/base" }, { name: "SystemRoot", value: "C:\\Windows" }],
    declared: 1,
  });
  const native = out.rows.find((r) => r.name === libraryRow.name);
  const pathEntries = native.env.filter((e) => e.name === "PATH");
  assert.equal(pathEntries.length, 1);
  assert.equal(pathEntries[0].value, "/row/wins", "row-declared value is not overridden");
  assert.equal(native.env.find((e) => e.name === "SystemRoot").value, "C:\\Windows", "missing base name is added");
});

test("without stdioEnv (darwin default) doubao rows keep env: [] — byte-compatible", () => {
  const out = mcpRowsForHarness({ harness: "doubao-acp", rows: [legalRow], bridge: BRIDGE, declared: 1 });
  assert.deepEqual(out.rows[0].env, []);
});
