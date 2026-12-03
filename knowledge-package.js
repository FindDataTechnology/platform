// Host wiring for the extracted knowledge product. All knowledge behavior lives
// in @finddatatechnology/fd-knowledge; this file only injects the host's
// environment-resolved roots and storage port.
import path from "node:path";
import { configureKnowledge, ensureIndexReady, setKnowledgeConfigResolver } from "@finddatatechnology/fd-knowledge/core/knowledge-store.js";
import { setPublicDirResolver } from "@finddatatechnology/fd-knowledge/core/knowledge-publication.js";
import { betterSqlitePort } from "./knowledge-ports.js";

configureKnowledge({ storagePort: betterSqlitePort });
setKnowledgeConfigResolver(() => ({
  knowledgeDir: process.env.KNOWLEDGE_DIR || path.join(process.env.PLATFORM_DATA_DIR || process.cwd(), "knowledge"),
  sharedDir: process.env.KNOWLEDGE_SHARED_DIR || null,
  defaultAudience: process.env.KNOWLEDGE_DEFAULT_AUDIENCE || null,
}));
setPublicDirResolver(() => process.env.KNOWLEDGE_PUBLIC_DIR || null);
// A fresh cell with an existing Markdown bundle and an empty index must search
// real hits, not "no matches". Idempotent: an already-built index is kept.
ensureIndexReady({ log: (line) => console.log(line) });

export * from "@finddatatechnology/fd-knowledge/core/index.js";
