// Host wiring for the extracted knowledge product. All knowledge behavior lives
// in @finddatatechnology/fd-knowledge; this file only injects the host's
// environment-resolved roots and storage port.
import path from "node:path";
import { configureKnowledge, setKnowledgeConfigResolver } from "@finddatatechnology/fd-knowledge/core/knowledge-store.js";
import { setPublicDirResolver } from "@finddatatechnology/fd-knowledge/core/knowledge-publication.js";
import { betterSqlitePort } from "./knowledge-ports.js";

configureKnowledge({ storagePort: betterSqlitePort });
setKnowledgeConfigResolver(() => ({
  knowledgeDir: process.env.KNOWLEDGE_DIR || path.join(process.env.PLATFORM_DATA_DIR || process.cwd(), "knowledge"),
  sharedDir: process.env.KNOWLEDGE_SHARED_DIR || null,
  defaultAudience: process.env.KNOWLEDGE_DEFAULT_AUDIENCE || null,
}));
setPublicDirResolver(() => process.env.KNOWLEDGE_PUBLIC_DIR || null);

export * from "@finddatatechnology/fd-knowledge/core/index.js";
