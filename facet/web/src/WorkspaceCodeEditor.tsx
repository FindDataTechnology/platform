// ── Facet workspace code editor — host shell over the FD editor adapter ──────
//
// The editing engine (CodeMirror 6, per-language lazy grammars, token-driven
// chrome) lives in `@finddatatechnology/facet-components/adapters/editor`.
// This module keeps the workspace's prop surface and test hooks stable.

import { CodeEditor } from "@finddatatechnology/facet-components/adapters/editor";
import { editorLanguageForPath } from "./workspace-editor-language";
export { editorLanguageForPath };

export interface WorkspaceCodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSave?: () => void;
  language?: string;
  readOnly?: boolean;
  testId?: string;
  ariaLabel?: string;
}

export function WorkspaceCodeEditor({
  value,
  onChange,
  onSave,
  language = "text",
  readOnly = false,
  testId = "acp-file-editor",
  ariaLabel,
}: WorkspaceCodeEditorProps) {
  return (
    <CodeEditor
      value={value}
      onChange={onChange}
      onSave={onSave}
      language={language}
      readOnly={readOnly}
      testId={testId}
      shellTestId="acp-file-editor-shell"
      ariaLabel={ariaLabel}
    />
  );
}
