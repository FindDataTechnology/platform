// ── facet ability: local ability registry operator CLI ───────────────────────
//
// The HTTP `/api/abilities` publish path stays RBAC-gated (creators / platform
// / admin). This CLI is the explicit local operator surface for loopback /
// single-operator deployments where the caller already holds the local PG
// credential: it uses the same immutable store + manifest validation, but never
// opens an anonymous HTTP write path.
//
//   facet ability validate --file <manifest.json|-> 
//       Validate an ability manifest (ability/1) without touching the store.
//
//   facet ability publish --file <manifest.json|-> [--channel stable]
//                         [--published-by <actor>] [--url <postgres-url>]
//       Publish an immutable ability version through the local ability store.
//       Re-publishing the same content is idempotent (unchanged=true); a
//       different digest for an existing version fails closed.
//
//   facet ability list
//       List registry abilities (id / versions / channel pointers / digest).
//
//   facet ability show <abilityId> [--version <version>]
//       Show one ability (defaults to stable/latest) including manifest and
//       all published versions.
//
// Output is one JSON object per line on stdout (`{ok:true,...}`), structured
// errors on stderr (`{ok:false,error:{code,message,details?}}`), PG required
// for store commands (FACET_PG_URI / FACET_PG_* or --url).

import fs from "node:fs";
import path from "node:path";
import { openFacetDatabase } from "../../lib/facet-pg-store.js";
import { createAbilityStore } from "../../lib/ability-store.js";
import { validateAbilityManifest, ABILITY_SCHEMA } from "../../packages/facet-kernel/src/ability.js";

export const ABILITY_USAGE = [
  "usage: facet ability <validate|publish|list|show> [options]",
  "",
  "  validate --file <manifest.json|->",
  "      校验 ability/1 manifest（不读写能力库）；valid 退出 0，invalid 退出 1。",
  "  publish --file <manifest.json|-> [--channel <name>] [--published-by <actor>] [--url <postgres-url>]",
  "      通过本地 ability store 发布不可变版本；同内容幂等 unchanged=true，同版本不同内容拒绝。",
  "  list",
  "      列出本地能力库中的 ability（id / latest / stable / channels）。",
  "  show <abilityId> [--version <version>]",
  "      查看单个 ability（默认 stable/latest），含 manifest 与全部已发布版本。",
  "",
  "说明：HTTP `POST /api/abilities` 仍要求 creators/platform/admin 身份；本命令是持有本地 PG 凭据的",
  "运维/单机操作面，不改变 HTTP RBAC，也不提供任何匿名 HTTP 写入能力。",
].join("\n");

const BOOLEAN_FLAGS = new Set(["help", "json"]);

function parseAbilityArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else if (i + 1 < argv.length) {
        value = argv[i + 1];
        i += 1;
      } else {
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "USAGE" });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function errorPayload(err) {
  if (err?.code === "USAGE" || err?.code === "UNKNOWN_COMMAND") {
    return {
      ok: false,
      error: { code: String(err.code).toLowerCase(), message: err.message || String(err) },
    };
  }
  const details = Array.isArray(err?.details) && err.details.length ? { details: err.details } : {};
  return {
    ok: false,
    error: {
      code: String(err?.code || "ABILITY_ERROR").toLowerCase(),
      message: err?.message || String(err),
      ...details,
    },
  };
}

function readManifestFile(file) {
  if (!file) throw Object.assign(new Error("缺少 --file <manifest.json|->"), { code: "USAGE" });
  let text;
  try {
    text = file === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(path.resolve(file), "utf8");
  } catch (err) {
    throw Object.assign(new Error(`读取 ${file} 失败：${err?.message || err}`), {
      code: "ABILITY_FILE_READ_FAILED",
    });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw Object.assign(new Error(`${file} 不是合法 JSON：${err?.message || err}`), {
      code: "ABILITY_FILE_INVALID",
    });
  }
}

function openLocalStore({ flags, deps }) {
  const openDatabase = deps.openDatabase ?? openFacetDatabase;
  const createStore = deps.createStore ?? createAbilityStore;
  const env = flags.url ? { ...process.env, FACET_PG_URI: String(flags.url) } : process.env;
  const opened = openDatabase({ label: "packs", env });
  const db = opened.db;
  return { store: createStore({ db }), db };
}

export async function abilityMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  let parsed;
  try {
    parsed = parseAbilityArgs(Array.isArray(argv) ? argv : []);
  } catch (err) {
    logError(JSON.stringify(errorPayload(err)));
    return 2;
  }
  const { flags, positional } = parsed;
  const sub = positional[0] ?? (flags.help ? "help" : "");
  if (flags.help || sub === "help" || !sub) {
    log(ABILITY_USAGE);
    return flags.help ? 0 : 2;
  }
  const allowed = new Set(["validate", "publish", "list", "show"]);
  if (!allowed.has(sub)) {
    logError(JSON.stringify(errorPayload(Object.assign(new Error(`unknown ability subcommand '${sub}'`), { code: "UNKNOWN_COMMAND" }))));
    return 2;
  }
  let ownedDb = null;
  let store = deps.store ?? null;
  try {
    if (sub === "validate") {
      const manifest = readManifestFile(flags.file);
      const verdict = validateAbilityManifest(manifest);
      log(
        JSON.stringify({
          ok: verdict.ok,
          schema: ABILITY_SCHEMA,
          valid: verdict.ok,
          errors: verdict.errors,
        }),
      );
      return verdict.ok ? 0 : 1;
    }
    const pendingManifest = sub === "publish" ? readManifestFile(flags.file) : null;
    let abilityId = null;
    if (sub === "show") {
      abilityId = String(positional[1] ?? "").trim();
      if (!abilityId) throw Object.assign(new Error("缺少 abilityId"), { code: "USAGE" });
    }
    if (!store) {
      const opened = openLocalStore({ flags, deps });
      store = opened.store;
      ownedDb = opened.db;
    }
    if (sub === "publish") {
      const channel = flags.channel ? String(flags.channel) : "stable";
      const publishedBy = flags["published-by"] ? String(flags["published-by"]) : "facet-cli";
      const result = store.publish({ manifest: pendingManifest, channel, publishedBy });
      log(
        JSON.stringify({
          ok: true,
          unchanged: Boolean(result.unchanged),
          abilityId: result.abilityId,
          version: result.version,
          digest: result.digest,
          channel: result.channel || channel,
          publishedAt: result.publishedAt,
          publishedBy,
        }),
      );
      return 0;
    }
    if (sub === "list") {
      const abilities = store.listAbilities();
      log(
        JSON.stringify({
          ok: true,
          schema: "ability-catalog/2",
          count: abilities.length,
          abilities,
        }),
      );
      return 0;
    }
    if (sub === "show") {
      const version = flags.version ? String(flags.version) : null;
      const ability = store.getAbility(abilityId, { version });
      if (!ability) {
        logError(
          JSON.stringify({
            ok: false,
            error: {
              code: "ability_not_found",
              message: `ability '${abilityId}'${version ? `@${version}` : ""} not found`,
            },
          }),
        );
        return 1;
      }
      log(JSON.stringify({ ok: true, ability }));
      return 0;
    }
    throw Object.assign(new Error(`unknown ability subcommand '${sub}'`), { code: "UNKNOWN_COMMAND" });
  } catch (err) {
    logError(JSON.stringify(errorPayload(err)));
    if (Number.isInteger(err?.exitCode)) return err.exitCode;
    const code = err?.code;
    if (code === "USAGE" || code === "UNKNOWN_COMMAND") return 2;
    return 1;
  } finally {
    if (ownedDb && typeof ownedDb.close === "function") {
      try {
        ownedDb.close();
      } catch {
        // best-effort close; the CLI process is exiting
      }
    }
  }
}