// Thin host wrapper — REST behavior lives in fd-knowledge.
//
// Standalone deployment (openspec: knowledge-standalone-deploy 2.1):
// knowledge runs as its own service (the fd-knowledge Deployment behind the
// edge /api/knowledge route). The platform's in-process mount is OFF by
// default; PLATFORM_KNOWLEDGE_INPROC=1 re-enables it as the migration-window
// rollback switch. With the switch off this shim loads neither fd-knowledge/http
// nor its host wiring (knowledge-package.js), so importing the route module in
// the default standalone topology stays side-effect free from knowledge's REST face.
//
// Migration note (rollback window):
//   1. Stand up the fd-knowledge pod and verify it read-only.
//   2. Point edge /api/knowledge/* at the new Service.
//   3. Leave PLATFORM_KNOWLEDGE_INPROC unset on platform (default off).
//   4. Rollback: set PLATFORM_KNOWLEDGE_INPROC=1 on platform ONLY after edge
//      has cut over — platform and the standalone pod own the same SQLite file
//      shape and must never write to one store concurrently.
//   5. After one version cycle, delete this shim and knowledge-package.js.
import { createRequire } from "node:module";

export const PLATFORM_KNOWLEDGE_INPROC_ENV = "PLATFORM_KNOWLEDGE_INPROC";

export function isKnowledgeInprocEnabled(env = process.env) {
  return env?.[PLATFORM_KNOWLEDGE_INPROC_ENV] === "1";
}

// Boot-log line for the mount decision — single source of truth for the
// "grep 注册面/log 断言" half of the 2.1 criterion, so server.js does not
// re-derive the branch and drift from the switch.
export function knowledgeMountLogLine(env = process.env) {
  return isKnowledgeInprocEnabled(env)
    ? "[knowledge] in-process mount ON (PLATFORM_KNOWLEDGE_INPROC=1)"
    : "[knowledge] in-process mount OFF (standalone fd-knowledge owns /api/knowledge)";
}

export function registerKnowledgeRoutes(ctx, env = process.env) {
  if (!isKnowledgeInprocEnabled(env)) return false;
  // Loaded lazily, only behind the switch: knowledge-package.js configures the
  // shared knowledge store on import, which the standalone topology must not do.
  const require = createRequire(import.meta.url);
  require("../../knowledge-package.js");
  const { registerKnowledgeRoutes: register } = require("@finddatatechnology/fd-knowledge/http");
  register(ctx);
  return true;
}
