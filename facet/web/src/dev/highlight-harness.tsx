/**
 * DEV-ONLY harness for the one syntax-highlight runtime.
 *
 * Not in any production build: vite's rollup input is `index.html` only, so this
 * html/entry pair exists solely when `vite dev` serves the folder. It exists
 * because "the highlighter compiles and the unit test passes" is not the same
 * claim as "a human looked at the tokens on screen" — the workspace editor needs
 * a textarea + overlay and the chat code block needs a real conversation, and
 * neither is reachable from a headless screenshot. This page mounts both shapes
 * against the same adapter so one screenshot covers them.
 */
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { highlightToHtml } from "@finddatatechnology/facet-components/adapters/highlight";

// The real token sheet: tailwind tokens, color-scheme, and the `.shiki`
// dual-theme rules. A harness without it would prove nothing about colour.
import "../facet.css";
import { WorkspaceCodeEditor } from "../WorkspaceCodeEditor";

const TS_SAMPLE = `// FACET ability op envelope — the shape every dashboard widget reads
export interface ReadEnvelope<T> {
  ok: boolean;
  data: T | null;
  sources: Array<{ label: string; href?: string }>;
  sampledAt: string;
  reason?: string;
}

export async function readAbilityOp<T>(ability: string, op: string): Promise<ReadEnvelope<T>> {
  const response = await fetch(\`/api/ability-ops/\${ability}/\${op}\`);
  if (!response.ok) {
    return { ok: false, data: null, sources: [], sampledAt: new Date().toISOString(), reason: response.statusText };
  }
  return (await response.json()) as ReadEnvelope<T>;
}
`;

const PY_SAMPLE = `def board_skill_ops(query=None):
    """Read real local sources; never fabricate a zero."""
    receipts = json.loads(RECEIPTS.read_text())
    passed = [r for r in receipts if r["status"] == "pass"]
    return {"ok": True, "data": {"total": len(receipts), "passed": len(passed)}}
`;

function ChatCodeBlock({ code, lang }: { code: string; lang: string }) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void highlightToHtml(code, lang).then((out) => {
      if (live) setHtml(out);
    });
    return () => {
      live = false;
    };
  }, [code, lang]);
  if (!html) return <pre className="plain">{code}</pre>;
  // biome-ignore lint/security/noDangerouslySetInnerHtml: 本机 dev harness 专用：html 来自我们自己的 shiki 适配器（toHtml），不是模型输出，也不进生产路由。
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}

function Harness() {
  const [value, setValue] = useState(TS_SAMPLE);
  return (
    <main style={{ padding: 24, display: "grid", gap: 24, fontFamily: "system-ui, sans-serif" }}>
      <h1 style={{ fontSize: 18, margin: 0 }}>语法高亮：唯一运行时（dev harness）</h1>
      <section style={{ display: "grid", gap: 8 }}>
        <h2 style={{ fontSize: 14, margin: 0 }}>workspace 编辑器（textarea + 高亮叠层）</h2>
        <div
          style={{
            height: 260,
            border: "1px solid #444",
            borderRadius: 8,
            overflow: "hidden",
            // The editor is `flex-1` with every layer absolutely positioned; it
            // needs both a positioned AND a flex parent, otherwise it collapses
            // to zero height and paints nothing.
            position: "relative",
            display: "flex",
          }}
        >
          <WorkspaceCodeEditor value={value} onChange={setValue} language="typescript" />
        </div>
      </section>
      <section style={{ display: "grid", gap: 8 }}>
        <h2 style={{ fontSize: 14, margin: 0 }}>聊天代码块（shiki 双主题 pre）· python</h2>
        <ChatCodeBlock code={PY_SAMPLE} lang="python" />
      </section>
      <section style={{ display: "grid", gap: 8 }}>
        <h2 style={{ fontSize: 14, margin: 0 }}>未知语言退化（不报错、不清空）</h2>
        <ChatCodeBlock code={"some <unknown> markup & entities"} lang="brainfuck" />
      </section>
    </main>
  );
}

const root = document.getElementById("highlight-harness-root");
if (root) createRoot(root).render(<Harness />);
