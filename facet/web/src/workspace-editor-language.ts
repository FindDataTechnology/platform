// 编辑器扩展名 → Prism 语言名（纯函数，无 prismjs 依赖）。
// 单独成模块：WorkspacePanel 渲染文件页时只需要它，不必先加载整个编辑器与 prismjs。

const EXTENSION_LANGUAGE: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  css: "css",
  scss: "css",
  less: "css",
  html: "markup",
  htm: "markup",
  xml: "markup",
  svg: "markup",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  py: "python",
  yml: "yaml",
  yaml: "yaml",
  sql: "sql",
  go: "go",
  rs: "rust",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  diff: "diff",
  patch: "diff",
};

export function editorLanguageForPath(path: string, fallback?: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = base.lastIndexOf(".");
  if (dot >= 0) {
    const byExt = EXTENSION_LANGUAGE[base.slice(dot + 1)];
    if (byExt) return byExt;
  }
  if (base === "dockerfile") return "bash";
  if (base === "makefile") return "bash";
  return fallback || "text";
}
