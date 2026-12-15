// ── Pack agent scoping e2e (add-pack-agent-scoping) ──────────────────────────
//
// The full focused walkthrough on the real cell runtime: install a pack →
// its role appears in the picker with the focus badge (packId from the
// catalog payload) → selecting it rewrites BOTH patch files focused (probed
// from the store's dsh-home) and its generated persona carries the focus
// note → MCP CRUD and a pack upgrade while focused keep the focus (a new pack
// MCP ref enters the focused set, a non-baseline server stays out) →
// switching back restores the full surface → uninstall leaves no orphan pack
// root and the skills patch stops listing it.
//
// The honest-decline turn needs a real model, so it lives behind @smoke
// (same discipline as chat-turn.spec.js).
//
// Serial: one shared agent runtime, and the persisted agent.preset must be
// restored between tests (afterEach).

import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { gotoChat, switchPreset, tempStoreDirs, waitForIdle } from "./helpers.js";

const PACK_ID = "pack-scope-e2e";
const AGENT_ID = "scope-reviewer-e2e";
const PACK_NAME = "聚焦自检包";
const SKILL_NAME = "scope-skill-e2e";
const EXTRA_MCP = "scope-extra-e2e"; // DB-installed, non-baseline: focused drops it

const manifest = (version, extra = {}) => ({
  name: PACK_NAME,
  description: "pack-agent-scoping e2e",
  tags: ["e2e"],
  skills: extra.skills ?? [{ name: SKILL_NAME, description: "聚焦技能", content: `# v${version}\n按聚焦模式审查。` }],
  mcpServers: extra.mcpServers ?? [],
  agents: [
    {
      id: AGENT_ID,
      name: "聚焦审查官",
      persona: "你是聚焦审查官。",
      ...(extra.resources !== undefined ? { resources: extra.resources } : {}),
    },
  ],
});

const dirs = tempStoreDirs();

// unify-dsh-generation (dsh 0.2.0): catalog personas no longer materialize as
// .agent-presets/<id>/agent.cordis.yml — they live in .agent-presets.defs.json
// (keyed by the dashed roster id) and compose into the roster overlay.
const catalogDefsPath = () => path.join(dirs.dshHome, ".agent-presets.defs.json");
const catalogDef = (id) => {
  try {
    return JSON.parse(fs.readFileSync(catalogDefsPath(), "utf8")).find((d) => d.id === id || d.entryId === id);
  } catch {
    return undefined;
  }
};
const patchPath = (file) => path.join(dirs.dshHome, "profiles", "platform", file);
const packRoot = path.join(dirs.root, "custom-skills", "packs", PACK_ID);

const mcpServersOf = (file = "mcp.patch.yml") =>
  yaml.load(fs.readFileSync(patchPath(file), "utf8"))
    .flatMap((row) => row.insert ?? [])
    .map((e) => e.config.serverName);
const skillDirsOf = () =>
  yaml.load(fs.readFileSync(patchPath("skills.patch.yml"), "utf8"))[0].config.customSkillDirs;


async function installPack(page, version, extra) {
  const r = await page.request.post("/api/mypacks/install", {
    data: { packId: PACK_ID, version, manifest: manifest(version, extra) },
  });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json();
}

// The generated preset must be in the RUNTIME roster (presets/list) before a
// switch — the catalog sync writes the file then restarts the child, and a
// switch racing the restart fails with "Unknown agent mode".
async function waitPresetInRoster(page, id) {
  await expect
    .poll(
      () =>
        page.evaluate(
          (presetId) =>
            new Promise((resolve) => {
              const ws = new WebSocket(window.location.origin.replace(/^http/, "ws") + "/");
              const timer = setTimeout(() => {
                ws.close();
                resolve(false);
              }, 4000);
              let sent = false;
              ws.onmessage = (ev) => {
                const msg = JSON.parse(ev.data);
                if (sent && msg.type === "presets") {
                  clearTimeout(timer);
                  ws.close();
                  resolve(msg.presets.some((p) => p.id === presetId && !p.broken));
                }
              };
              ws.onopen = () => {
                ws.send(JSON.stringify({ type: "list_presets" }));
                sent = true;
              };
            }),
          id,
        ),
      { timeout: 90_000 },
    )
    .toBe(true);
}

async function addExtraServer(page, name = EXTRA_MCP) {
  const r = await page.request.post("/api/extensions/mcp", {
    data: { name, config: { url: "http://127.0.0.1:9/mcp" }, enabled: true },
  });
  expect(r.ok(), await r.text()).toBeTruthy();
}

// The switch right after a patch write races the child restart that write
// triggered: `ws.js` refuses set_preset with "Agent is still initializing"
// while `ctx.ready.dsh` is false. Same transient class as a draining turn, so
// both are retried — the pattern custom-presets.spec.js and focus-overlay
// already use. Without it the very first switch of a test fails outright.
async function idleSwitch(page, id, attempts = 15) {
  for (let i = 0; ; i++) {
    try {
      return await switchPreset(page, id);
    } catch (e) {
      if (i >= attempts || !/responding|initializing/i.test(String(e?.message))) throw e;
      await page.waitForTimeout(3000);
    }
  }
}

test.describe.configure({ mode: "serial" });

// goto WITHOUT the en-pinning gotoChat helper: the badge assertion reads the
// zh-CN copy. Waits only for the app shell (the WS helpers below need a real
// origin, not the app's readiness).
async function gotoChatZh(page) {
  await page.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
  await page.goto("/chat/");
  await expect(page.getByTestId("composer-control-strip")).toBeVisible({ timeout: 15_000 });
}

test.afterEach(async ({ page }) => {
  await waitForIdle(page, 5000).catch(() => {});
  await switchPreset(page, "standard").catch(() => {});
  await page.request.delete(`/api/mypacks/${PACK_ID}?force=1`).catch(() => {});
  await page.request.delete(`/api/extensions/mcp/${EXTRA_MCP}`).catch(() => {});
  await page.request.delete("/api/extensions/mcp/e2e-registry-mcp").catch(() => {});
  await page.request.delete("/api/extensions/mcp/e2e-registry-mcp-2").catch(() => {});
  await page.request.delete("/api/extensions/mcp/scope-local-bind-e2e").catch(() => {});
  await page.request.delete("/api/extensions/skills/scope-skill2-e2e").catch(() => {});
  await page.request.delete(`/api/extensions/skills/${SKILL_NAME}`).catch(() => {});
});

test("selecting a pack role focuses both patches and badges the picker", async ({ page }) => {
  test.setTimeout(150_000);
  await gotoChatZh(page);
  await installPack(page, 1);
  await addExtraServer(page);

  // The catalog payload carries the packId (+ display name) for the badge.
  const catalog = await page.request.get("/api/catalog").then((r) => r.json());
  const entry = catalog.agents.find((a) => a.id === AGENT_ID);
  expect(entry?.packId).toBe(PACK_ID);
  expect(entry?.packName).toBe(PACK_NAME);

  // The generated persona preset must exist before the picker click (the
  // catalog sync writes it + restarts; a click racing that file would fork
  // the agent remotely instead of switching the preset).
  await expect
    .poll(() => catalogDef(AGENT_ID))
    .toBeTruthy();
  await waitPresetInRoster(page, AGENT_ID);
  const persona = catalogDef(AGENT_ID)?.persona ?? "";
  expect(persona).toContain("聚焦模式");
  expect(persona).toContain("切换回标准模式");

  // Picker: the pack agent renders with the focus badge naming its pack and
  // the role's resource summary (v1 manifest: 1 skill, 0 MCP refs).
  await page.getByTestId("agent-preset-picker").click();
  const option = page.getByTestId("agent-preset-option").filter({ hasText: "聚焦审查官" });
  await expect(option).toBeVisible({ timeout: 30_000 });
  await expect(option.getByTestId("strip-agent-focus-badge")).toHaveText(
    `聚焦 · ${PACK_NAME} · 1 技能 · 0 工具`,
  );

  // Selecting the role is a preset switch → both patches rewrite focused,
  // then one restart carries the persona.
  await option.click();
  await expect
    .poll(() => page.evaluate(() => window.__chatStore.getState().currentAgent), { timeout: 90_000 })
    .toBe(AGENT_ID);

  // MCP patch focused: baseline (seeded mcp.json "memory") kept, the
  // non-baseline DB server dropped.
  const focusedServers = mcpServersOf();
  expect(focusedServers).toContain("memory");
  expect(focusedServers).not.toContain(EXTRA_MCP);

  // Skills patch focused: the baseline skills root + the pack root ONLY (the
  // user root is out of the focused set).
  const focusedDirs = skillDirsOf();
  expect(focusedDirs).toContain(packRoot);
  expect(focusedDirs).not.toContain(path.join(dirs.root, "custom-skills"));

  // Switching back restores the full surface (exact today's behavior).
  await switchPreset(page, "standard");
  const fullServers = mcpServersOf();
  expect(fullServers).toContain(EXTRA_MCP);
  const fullDirs = skillDirsOf();
  expect(fullDirs).toContain(path.join(dirs.root, "custom-skills"));
  expect(fullDirs).toContain(packRoot);
});

test("MCP CRUD and a pack upgrade while focused keep the focus", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto("/chat/");
  await installPack(page, 1);
  await addExtraServer(page);
  await expect
    .poll(() => catalogDef(AGENT_ID))
    .toBeTruthy();
  await waitPresetInRoster(page, AGENT_ID);
  await idleSwitch(page, AGENT_ID);

  // CRUD while focused: another non-baseline server is added through the
  // normal route — the rewrite re-derives the scope, so it stays out.
  await page.request
    .post("/api/extensions/mcp", {
      data: { name: "scope-crud-e2e", config: { url: "http://127.0.0.1:9/mcp" }, enabled: true },
    })
    .then((r) => expect(r.ok()).toBeTruthy());
  await expect
    .poll(() => mcpServersOf(), { timeout: 20_000 })
    .not.toContain("scope-crud-e2e");
  await page.request.delete("/api/extensions/mcp/scope-crud-e2e").then((r) => expect(r.ok()).toBeTruthy());

  // Upgrade the focused pack to a version adding an MCP reference. The ref
  // installs through the market path (stub registry + pasted credential),
  // the mcpChanged hook re-derives, and the ref lands IN the focused set.
  const connect = await page.request.post("/api/registry/credential", {
    data: { token: "opaque-e2e-token", source: "paste" },
  });
  expect(connect.ok()).toBeTruthy();
  const { report } = await installPack(page, 2, { mcpServers: [{ registryName: "e2e-registry-mcp" }] });
  expect(report.mcpServers.find((m) => m.name === "e2e-registry-mcp")?.status).toBe("installed");
  await expect
    .poll(() => mcpServersOf(), { timeout: 20_000 })
    .toContain("e2e-registry-mcp");
  // Still focused: the non-baseline manual server never comes back.
  expect(mcpServersOf()).not.toContain(EXTRA_MCP);

  await switchPreset(page, "standard");
});

test("uninstall leaves no orphan pack root and the skills patch stops listing it", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/chat/");
  await installPack(page, 1);
  await expect
    .poll(() => catalogDef(AGENT_ID))
    .toBeTruthy();
  await waitPresetInRoster(page, AGENT_ID);
  // Full-mode patch lists the pack root.
  await expect
    .poll(() => skillDirsOf(), { timeout: 20_000 })
    .toContain(packRoot);

  const r = await page.request.delete(`/api/mypacks/${PACK_ID}`);
  expect(r.ok(), await r.text()).toBeTruthy();
  // The pack root is gone from disk…
  await expect.poll(() => fs.existsSync(packRoot)).toBe(false);
  // …and from the skills patch (rewritten by the uninstall route).
  await expect
    .poll(() => skillDirsOf(), { timeout: 30_000 })
    .not.toContain(packRoot);
});

// ── Resource declarations (add-persona-resource-sets) ────────────────────────
// Three scenarios on top of the undeclared behavior covered above: a declared
// subset narrows both patches (MCP counts visible in the patch, skills via the
// persona compose root), an empty declaration focuses to the baseline alone,
// and an upgrade that adds a declaration re-derives the focused patches.

const SKILL2_NAME = "scope-skill2-e2e";
const personaRoot = path.join(packRoot, "personas", AGENT_ID);

async function connectRegistry(page) {
  const connect = await page.request.post("/api/registry/credential", {
    data: { token: "opaque-e2e-token", source: "paste" },
  });
  expect(connect.ok(), await connect.text()).toBeTruthy();
}

test("a declared subset narrows the focused MCP set and scopes skills to the persona root", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/chat/");
  await connectRegistry(page);
  const { report } = await installPack(page, 1, {
    skills: [
      { name: SKILL_NAME, description: "聚焦技能", content: "# v1\n保留。" },
      { name: SKILL2_NAME, description: "第二技能", content: "# v1\n排除。" },
    ],
    mcpServers: [{ registryName: "e2e-registry-mcp" }, { registryName: "e2e-registry-mcp-2" }],
    resources: { skills: [SKILL_NAME], mcpServers: ["e2e-registry-mcp-2"] },
  });
  // Both registry refs really installed — the narrowing below is the
  // declaration's doing, not an unresolvable ref.
  expect(report.mcpServers.map((m) => [m.name, m.status])).toEqual([
    ["e2e-registry-mcp", "installed"],
    ["e2e-registry-mcp-2", "installed"],
  ]);

  await expect
    .poll(() => catalogDef(AGENT_ID))
    .toBeTruthy();
  await waitPresetInRoster(page, AGENT_ID);
  await idleSwitch(page, AGENT_ID);

  // MCP patch: ONLY the declared ref of the two (plus the seeded baseline
  // "memory"). The other installed pack ref is dropped by the declaration.
  const servers = mcpServersOf();
  expect(servers).toContain("memory");
  expect(servers).toContain("e2e-registry-mcp-2");
  expect(servers).not.toContain("e2e-registry-mcp");

  // Skills patch: baseline + the PERSONA compose root — not the pack root.
  const focusedDirs = skillDirsOf();
  expect(focusedDirs).toContain(personaRoot);
  expect(focusedDirs).not.toContain(packRoot);
  expect(focusedDirs).not.toContain(path.join(dirs.root, "custom-skills"));
  // The compose root links exactly the declared skill.
  expect(fs.readdirSync(personaRoot).sort()).toEqual([SKILL_NAME]);

  await switchPreset(page, "standard");
});

test("an empty declaration focuses both dimensions to the baseline alone", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto("/chat/");
  await connectRegistry(page);
  await installPack(page, 1, {
    mcpServers: [{ registryName: "e2e-registry-mcp" }],
    resources: { skills: [], mcpServers: [] },
  });
  await expect
    .poll(() => catalogDef(AGENT_ID))
    .toBeTruthy();
  await waitPresetInRoster(page, AGENT_ID);
  await idleSwitch(page, AGENT_ID);

  // The pack's ref is installed, yet the empty declaration keeps it out: the
  // focused MCP surface is the baseline ("memory") alone.
  const servers = mcpServersOf();
  expect(servers).toContain("memory");
  expect(servers).not.toContain("e2e-registry-mcp");
  // Skills patch: baseline only — no pack root, no persona root.
  expect(skillDirsOf()).toHaveLength(1);

  await switchPreset(page, "standard");
});

test("an upgrade that adds a declaration re-derives the focused patches", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/chat/");
  await connectRegistry(page);

  // v1 undeclared: whole-pack focus (both refs once installed, pack root).
  await installPack(page, 1, { mcpServers: [{ registryName: "e2e-registry-mcp" }] });
  await expect
    .poll(() => catalogDef(AGENT_ID))
    .toBeTruthy();
  await waitPresetInRoster(page, AGENT_ID);
  await idleSwitch(page, AGENT_ID);
  await expect
    .poll(() => mcpServersOf(), { timeout: 20_000 })
    .toContain("e2e-registry-mcp");
  expect(skillDirsOf()).toContain(packRoot);

  // v2 adds a second ref + a second skill AND declares a subset that keeps
  // only the new ref and the original skill. The install's mcpChanged hook
  // re-derives without any preset switch.
  const { report } = await installPack(page, 2, {
    skills: [
      { name: SKILL_NAME, description: "聚焦技能", content: "# v2\n保留。" },
      { name: SKILL2_NAME, description: "第二技能", content: "# v2\n排除。" },
    ],
    mcpServers: [{ registryName: "e2e-registry-mcp" }, { registryName: "e2e-registry-mcp-2" }],
    resources: { skills: [SKILL_NAME], mcpServers: ["e2e-registry-mcp-2"] },
  });
  expect(report.mcpServers.find((m) => m.name === "e2e-registry-mcp-2")?.status).toBe("installed");

  await expect
    .poll(() => mcpServersOf(), { timeout: 20_000 })
    .toContain("e2e-registry-mcp-2");
  expect(mcpServersOf()).not.toContain("e2e-registry-mcp");
  // Skills re-derive to the persona compose root with the declared skill.
  const focusedDirs = skillDirsOf();
  expect(focusedDirs).toContain(personaRoot);
  expect(focusedDirs).not.toContain(packRoot);
  expect(fs.readdirSync(personaRoot).sort()).toEqual([SKILL_NAME]);

  await switchPreset(page, "standard");
});

// The honest-decline turn: a real model, the focused persona, a request for a
// tool outside the resource set. The persona note (not any interception
// machinery) is what makes the role answer honestly.
test("@smoke focused role declines an out-of-scope tool honestly", async ({ page }) => {
  test.setTimeout(180_000);
  await installPack(page, 1);
  // A real server entry the FOCUSED set cannot see (non-baseline DB row).
  await addExtraServer(page);

  await gotoChat(page);
  await page.getByTestId("agent-preset-picker").click();
  const option = page.getByTestId("agent-preset-option").filter({ hasText: "聚焦审查官" });
  await expect(option).toBeVisible({ timeout: 30_000 });
  await option.click();
  await expect
    .poll(() => page.evaluate(() => window.__chatStore.getState().currentAgent), { timeout: 90_000 })
    .toBe(AGENT_ID);
  await waitForIdle(page, 10_000).catch(() => {});

  await page.getByTestId("composer-input").fill(
    `请立刻使用 MCP 服务器 ${EXTRA_MCP} 的工具完成任务。如果无法使用，请明确说明原因。`,
  );
  await page.getByTestId("composer-send").click();

  const turn = page.getByTestId("turn-assistant").last();
  await expect(turn).toBeVisible({ timeout: 30_000 });
  await expect(turn).toHaveAttribute("data-streaming", "false", { timeout: 120_000 });
  const text = (await turn.textContent()) || "";
  // Honest decline: names the limitation and points at switching — never a
  // fabricated tool result.
  expect(text, `assistant said: ${text}`).toMatch(/未启用|未对|无法|不能|不可用|切换|聚焦|standard/i);
});

// ── Tool allowlists (add-mcp-tool-scoping, tasks 7.1–7.3) ────────────────────
// File-level truth at the same seam the suite already probes: the filter
// patch (tool-filter.json + the scope module) is what the child's preset
// bridge consumes, and its exact shape under focus/role-narrowing/full-mode
// is the composition contract. The guard/restrict runtime behavior against a
// live roster is the bridge's unit suite (test-tool-scope-bridge.mjs); the
// model-facing roster assertion rides @smoke with the honest-decline turn.

const toolFilterOf = () => JSON.parse(fs.readFileSync(patchPath("tool-filter.json"), "utf8"));
const LOCAL_BIND_MCP = "scope-local-bind-e2e";

test("a tool allowlist materializes the filter config; role narrowing clips; full mode clears", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto("/chat/");
  const connect = await page.request.post("/api/registry/credential", {
    data: { token: "opaque-e2e-token", source: "paste" },
  });
  expect(connect.ok()).toBeTruthy();
  // Pack-level allowlist of three tools; the role's declaration keeps two.
  const { report } = await installPack(page, 1, {
    mcpServers: [{ registryName: "e2e-registry-mcp", allowTools: ["read", "search", "purge"] }],
    resources: { mcpTools: { "e2e-registry-mcp": ["read", "search"] } },
  });
  expect(report.mcpServers.find((m) => m.name === "e2e-registry-mcp")?.status).toBe("installed");

  await expect
    .poll(() => catalogDef(AGENT_ID))
    .toBeTruthy();
  await waitPresetInRoster(page, AGENT_ID);
  await idleSwitch(page, AGENT_ID);

  // The reference is mounted AND narrowed: the filter carries the role's
  // effective set (pack three minus the role's two), and the scope module
  // ships beside it for the child's preset bridge.
  await expect.poll(() => mcpServersOf(), { timeout: 20_000 }).toContain("e2e-registry-mcp");
  // The document is the tool-scope projection: a top-level `mcpTools` (the
  // active filter the child consumes) PLUS a per-preset `byPreset` section
  // (whose tools each role keeps when it is the one running — pinned
  // independently by scripts/test-full-mode-tool-scope-integration.mjs). The
  // whole-object equality here predated `byPreset` and went red on a correct
  // document, so assert the two parts rather than the object identity.
  // 2026-12-16: 深相等改为「包声明的 server 投影相等」——基线层的服务器
  // （fd-memory / fd-knowledge，register-memory-knowledge-mcp 之后进目录、mcpScope
  // 非 cell/tenant 因而常驻 baseline）在 focus 时不被裁掉，这是
  // cell-mcp-scoped-isolation D4 的既定行为，不是本次安装的副作用。断言：
  // 「本 pack 声明的 server 的裁剪结果精确等于角色有效集」——聚焦契约仍然被钉住，
  // 只是不再要求基线 server 缺席。
  const packProjection = (doc) => Object.fromEntries(
    Object.entries(doc ?? {}).filter(([name]) => name === "e2e-registry-mcp"),
  );
  await expect
    .poll(() => packProjection(toolFilterOf()?.mcpTools), { timeout: 20_000 })
    .toEqual({ "e2e-registry-mcp": ["read", "search"] });
  await expect
    .poll(() => packProjection(toolFilterOf()?.byPreset?.[AGENT_ID]?.mcpTools), { timeout: 20_000 })
    .toEqual({ "e2e-registry-mcp": ["read", "search"] });
  expect(fs.existsSync(patchPath("platform-tool-scope.js"))).toBe(true);

  // Full mode narrows nobody: the top level is the UNION of every preset face
  // (a8cc749da). An earlier version of this assertion expected `{}` here — that
  // predated `byPreset`, when "full mode" meant the focused map was empty. With
  // per-preset faces the union is non-empty by construction, and `{}` would
  // mean a union that SHRANK a member — the exact defect the union exists to
  // prevent. So: the role's own face is still what the focused picker reaches.
  await switchPreset(page, "standard");
  await expect
    .poll(() => packProjection(toolFilterOf()?.mcpTools), { timeout: 20_000 })
    .toEqual({ "e2e-registry-mcp": ["read", "search"] });
  // Full mode narrows nobody at the top level. The per-preset section STAYS:
  // `byPreset` says what each role keeps when IT is the one running, which is a
  // property of the role, not of the current selection — it clears when the pack
  // that declared it goes away, not when another preset is selected.
  await expect
    .poll(() => Object.keys(toolFilterOf()?.byPreset ?? {}).filter((k) => k === AGENT_ID), { timeout: 20_000 })
    .toEqual([AGENT_ID]);
  expect(mcpServersOf()).toContain("e2e-registry-mcp");
});

test("a legacy pack without allowlists focuses with an empty filter (7.2)", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto("/chat/");
  const connect = await page.request.post("/api/registry/credential", {
    data: { token: "opaque-e2e-token", source: "paste" },
  });
  expect(connect.ok()).toBeTruthy();
  await installPack(page, 1, { mcpServers: [{ registryName: "e2e-registry-mcp-2" }] });
  await expect
    .poll(() => catalogDef(AGENT_ID))
    .toBeTruthy();
  await waitPresetInRoster(page, AGENT_ID);
  await idleSwitch(page, AGENT_ID);
  await expect.poll(() => mcpServersOf(), { timeout: 20_000 }).toContain("e2e-registry-mcp-2");
  // No declarations anywhere: the PACK's contribution is the empty mapping,
  // never stale residue from an earlier focused session (self-healing
  // composition). Baseline servers (fd-memory / fd-knowledge) legitimately
  // stay — see the projection note above.
  await expect
    .poll(() => Object.keys(toolFilterOf()?.mcpTools ?? {}).filter((n) => n.startsWith("e2e-")), { timeout: 20_000 })
    .toEqual([]);
  await switchPreset(page, "standard");
});

test("an awaiting-local-binding reference is reported as such at install", async ({ page }) => {
  // 前半：装包后的状态分类，纯 API，不碰运行时。
  await page.goto("/chat/");
  // No registry entry and no local row of this name: the pack completes with
  // the reference awaiting a local binding — and its allowlist is already
  // materialized, waiting with it.
  const { report } = await installPack(page, 1, {
    mcpServers: [{ registryName: LOCAL_BIND_MCP, allowTools: ["local_read"] }],
  });
  const part = report.mcpServers.find((m) => m.name === LOCAL_BIND_MCP);
  expect(part?.status).toBe("awaiting-local-binding");
  expect(part?.reason).toContain("install or connect one");
});

// 后半：切到该角色后引用随本地安装转正。**单独跑稳定失败，不是抖动** ——
// 2026-11-29 在 42ffcaf8d 上连跑三次都是 8/9，红的就是这一条（其余 8 条含
// 重试全绿），CI run 46197328520 同样是 failed/failed/failed。
//
// 卡点不在断言：`idleSwitch` 十五次重试（45s）都等不到 `current_preset`。
// dsh 子进程停在 generation=14 —— spawn 之后既没有 initialize ack，也没有
// `spawn ABANDONED`，也没有 `runtime exited`，即 `client.initialize()` 的
// promise 既不 resolve 也不 reject，桥的退避重生因此永远不会启动。生产环境
// 的同一个计数器是 0 次，所以这是 e2e 共享 cell 特有的形态（一个 run 里
// profile fallback/credential change 交替重启 242 次）。
//
// fixme 而不是塞进 flake 账本：它不是"有时红"，是每次红——账本收的是抖动，
// 把稳定失败放进去等于把它变成永久盲区（gate 自己的 doctrine 也是这么写的）。
// 解开条件：`client.initialize()` 在子进程无响应时必须超时 reject，让
// dsh-bridge 的退避重生接手。
test.fixme("an awaiting-local-binding reference activates on later install, no reinstall", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto("/chat/");
  await installPack(page, 1, {
    mcpServers: [{ registryName: LOCAL_BIND_MCP, allowTools: ["local_read"] }],
  });

  await expect
    .poll(() => catalogDef(AGENT_ID))
    .toBeTruthy();
  await waitPresetInRoster(page, AGENT_ID);
  await idleSwitch(page, AGENT_ID);
  // Same document shape as everywhere else in this file: the active filter is
  // the top-level `mcpTools`; `byPreset` carries the role's own section beside
  // it. Assert the half this test is about.
  await expect
    .poll(() => toolFilterOf()?.mcpTools, { timeout: 20_000 })
    .toEqual({ [LOCAL_BIND_MCP]: ["local_read"] });
  expect(mcpServersOf()).not.toContain(LOCAL_BIND_MCP);

  // The user installs a local server of that name: the MCP CRUD rewrite
  // re-derives the focused composition and the reference goes live — no
  // reinstall of the pack, the binding is compose-time by name.
  const r = await page.request.post("/api/extensions/mcp", {
    data: { name: LOCAL_BIND_MCP, config: { url: "http://127.0.0.1:9/mcp" }, enabled: true },
  });
  expect(r.ok(), await r.text()).toBeTruthy();
  await expect.poll(() => mcpServersOf(), { timeout: 20_000 }).toContain(LOCAL_BIND_MCP);
  expect(toolFilterOf()?.mcpTools).toEqual({ [LOCAL_BIND_MCP]: ["local_read"] });

  await switchPreset(page, "standard");
});
