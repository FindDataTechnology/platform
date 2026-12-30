/**
 * CodeMirror 6 language registry — each language is a dynamic import, so the
 * editor chunk only pays for the one grammar a file needs. Unknown languages
 * resolve to `null` (plain text), never to a growing all-grammars bundle.
 */

export const EDITOR_LANGUAGES = [
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "json",
  "markdown",
  "css",
  "html",
  "python",
  "bash",
  "yaml",
  "sql",
  "go",
  "rust",
  "java",
  "c",
  "cpp",
  "diff",
] as const;

export type EditorLanguage = (typeof EDITOR_LANGUAGES)[number];

const ALIASES: Record<string, EditorLanguage> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  zsh: "bash",
  md: "markdown",
  mdx: "markdown",
  yml: "yaml",
  rs: "rust",
  markup: "html",
  xml: "html",
  svg: "html",
  scss: "css",
  less: "css",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  h: "c",
};

const LOADERS: Record<EditorLanguage, () => Promise<unknown>> = {
  typescript: async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: true }),
  tsx: async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true }),
  javascript: async () => (await import("@codemirror/lang-javascript")).javascript(),
  jsx: async () => (await import("@codemirror/lang-javascript")).javascript({ jsx: true }),
  json: async () => (await import("@codemirror/lang-json")).json(),
  markdown: async () => (await import("@codemirror/lang-markdown")).markdown(),
  css: async () => (await import("@codemirror/lang-css")).css(),
  html: async () => (await import("@codemirror/lang-html")).html(),
  python: async () => (await import("@codemirror/lang-python")).python(),
  bash: async () =>
    (await import("@codemirror/language")).StreamLanguage.define(
      (await import("@codemirror/legacy-modes/mode/shell")).shell
    ),
  yaml: async () => (await import("@codemirror/lang-yaml")).yaml(),
  sql: async () => (await import("@codemirror/lang-sql")).sql(),
  go: async () =>
    (await import("@codemirror/language")).StreamLanguage.define(
      (await import("@codemirror/legacy-modes/mode/go")).go
    ),
  rust: async () => (await import("@codemirror/lang-rust")).rust(),
  java: async () => (await import("@codemirror/lang-java")).java(),
  c: async () => (await import("@codemirror/lang-cpp")).cpp(),
  cpp: async () => (await import("@codemirror/lang-cpp")).cpp(),
  diff: async () =>
    (await import("@codemirror/language")).StreamLanguage.define(
      (await import("@codemirror/legacy-modes/mode/diff")).diff
    ),
};

/** Normalise a language name/alias; unknown names become `"text"`. */
export function normalizeEditorLanguage(language: string | undefined): EditorLanguage | "text" {
  if (!language) return "text";
  const key = language.toLowerCase();
  if (key in LOADERS) return key as EditorLanguage;
  return ALIASES[key] ?? "text";
}

/** Resolve the CodeMirror extension for a language, or `null` for plain text. */
export async function loadEditorLanguage(language: string | undefined): Promise<unknown | null> {
  const id = normalizeEditorLanguage(language);
  if (id === "text") return null;
  try {
    return await LOADERS[id]();
  } catch {
    return null;
  }
}
