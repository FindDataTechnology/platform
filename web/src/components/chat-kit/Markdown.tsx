// Markdown renderer. remark-gfm for tables/strikethrough/task-lists.
// Code blocks are highlighted with shiki, loaded lazily so the initial paint
// isn't blocked. Inline code renders unhighlighted, monospace.
//
// SAFETY: rehype-raw is deliberately NOT enabled — raw HTML in model output
// is rendered as text, closing the XSS surface without needing DOMPurify.

import { memo, useEffect, useMemo, useState } from "react";
import { Markdown as FacetMarkdown } from "@finddatatechnology/facet-components/adapters/markdown";
import remarkGfm from "remark-gfm";
import { Copy, Check, Library } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { showToast } from "@/components/ui/toast";
import { EChart } from "@/components/EChart";
import { canonicalChartHash, parseChartOption, safeHref, useChatStore } from "@platform/core";
import { useChartCaptured } from "@/hooks/useResourceStatus";
import { usePreviewStore } from "@/hooks/usePreviewStore";
import { baseName, fileLinkRef, fileUrl } from "@/lib/file-preview";
import { Button } from "@/components/ui/button";
import { Table } from "@/components/ui/table";
import { highlightToHtml, resolveLang } from "@finddatatechnology/facet-components/adapters/highlight";

// 高亮走组件包唯一的 shiki 适配器（fine-grained：shiki/core + 显式语言），
// 不再是本文件私有的一份 highlighter —— 编辑器与文档面共用同一个实例。
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="text-[15px] leading-7 text-foreground">
      <FacetMarkdown
        text={text}
        remarkPlugins={[remarkGfm]}
        urlTransform={safeHref}
        components={{
          // Override everything explicitly — no @tailwindcss/typography needed.
          p: (props) => <p className="my-2 whitespace-pre-wrap" {...props} />,
          ul: (props) => <ul className="my-2 list-disc pl-6" {...props} />,
          ol: (props) => <ol className="my-2 list-decimal pl-6" {...props} />,
          li: (props) => <li className="my-1" {...props} />,
          h1: (props) => <h1 className="mb-2 mt-4 text-lg font-semibold" {...props} />,
          h2: (props) => <h2 className="mb-2 mt-4 text-base font-semibold" {...props} />,
          h3: (props) => <h3 className="mb-2 mt-3 text-sm font-semibold" {...props} />,
          a: MarkdownLink,
          code: CodeRenderer,
          pre: ({ children }) => <>{children}</>, // pre is emitted by CodeRenderer instead
          table: (props) => (
            <div className="my-2 overflow-x-auto">
              <Table unstyled className="min-w-full border-collapse text-xs" {...props} />
            </div>
          ),
          th: (props) => (
            <th className="border-b border-border px-2 py-1 text-left font-semibold" {...props} />
          ),
          td: (props) => <td className="border-b border-border px-2 py-1" {...props} />,
          blockquote: (props) => (
            <blockquote className="my-2 border-l-2 border-border pl-3 text-muted-foreground" {...props} />
          ),
        }}
      />
    </div>
  );
});

// A file reference in model output opens the preview drawer instead of
// navigating: our own file route verbatim, or a path naming any PRODUCED file
// type — not only the types the drawer can render (openspec:
// wire-unpreviewable-links-to-drawer). The rule is the same one the mini
// program's file chip resolves through, so a produced file behaves the same on
// both clients; an unrenderable type lands on the drawer's download action.
// Every other link keeps its normal behaviour.
// biome-ignore lint/suspicious/noExplicitAny: react-markdown passes an opaque, untyped props bag to custom renderers
function MarkdownLink({ href, children, ...rest }: any) {
  const openPreview = usePreviewStore((s) => s.open);
  const onClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    // Read the workspace at click time rather than subscribing: the drawer
    // resolves the path against the root the server currently serves from.
    const ref = fileLinkRef(href, useChatStore.getState().currentWorkspace);
    if (!ref) return;
    e.preventDefault();
    openPreview({ name: baseName(ref.rel), url: fileUrl(ref.root, ref.rel), ref });
  };
  return (
    <a
      className="text-primary underline underline-offset-2 hover:opacity-80"
      target="_blank"
      rel="noopener noreferrer"
      href={href}
      onClick={onClick}
      {...rest}
    >
      {children}
    </a>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
// biome-ignore lint/suspicious/noExplicitAny: react-markdown v9 passes an opaque, untyped props bag to custom code renderers
function CodeRenderer(props: any) {
  const { className, children, inline } = props;
  const raw = String(children ?? "").replace(/\n$/, "");
  // react-markdown v9 sometimes omits `inline` — infer from the presence of a
  // language className (block) or absence of newlines (inline).
  const isBlock = inline === false || /language-/.test(className ?? "") || raw.includes("\n");
  if (!isBlock) {
    return (
      <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{raw}</code>
    );
  }
  const lang = (className ?? "").replace(/^language-/, "").split(/\s+/)[0] || "text";
  if (lang === "echarts") return <ChartBlock code={raw} />;
  return <HighlightedCode code={raw} lang={lang} />;
}

// A fenced `echarts` block renders as a chart when its body parses as a JSON
// object, and as the ordinary code block otherwise — which is also the streaming
// case, since a half-arrived fence is simply unparseable and upgrades to a chart
// once it completes. No error state, no streaming-aware branch.
//
// A chart whose canonical fence hash is in the library carries a persistent
// "in library" badge (add-artifact-delivery): capture is invisible otherwise,
// and the badge is the reviewable trace that it happened. The hash correlation
// is the same canonicalization the server's capture applies, so live turns and
// reopened historical sessions badge identically.
function ChartBlock({ code }: { code: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [hash, setHash] = useState<string | null>(null);
  const captured = useChartCaptured(hash);

  useEffect(() => {
    let cancelled = false;
    canonicalChartHash(code)
      .then((h) => {
        if (!cancelled) setHash(h);
      })
      .catch(() => {
        if (!cancelled) setHash(null);
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  const option = useMemo(() => parseChartOption(code), [code]);
  if (!option) return <HighlightedCode code={code} lang="echarts" />;
  return (
    <div className="relative">
      <EChart option={option} />
      {captured && (
        <Button variant="bare"
          type="button"
          data-testid="chart-library-badge"
          onClick={() => navigate("/resources")}
          className="absolute right-3 top-5 z-10 flex items-center gap-1 rounded-full border border-border bg-background/90 px-2 py-0.5 text-[11px] text-muted-foreground shadow-sm backdrop-blur transition-colors hover:text-foreground"
          title={t("chat.chart.inLibrary")}
        >
          <Library className="h-3 w-3" />
          {t("chat.chart.inLibrary")}
        </Button>
      )}
    </div>
  );
}

function HighlightedCode({ code, lang }: { code: string; lang: string }) {
  const { t } = useTranslation();
  const [html, setHtml] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const effectiveLang = resolveLang(lang);

  useEffect(() => {
    if (!effectiveLang) {
      setHtml(null);
      return;
    }
    let live = true;
    (async () => {
      // 双主题输出（--shiki-light/--shiki-dark）由适配器统一给出，CSS 用
      // light-dark() 选一套；换主题只是重绘，不重新高亮。
      const out = await highlightToHtml(code, effectiveLang);
      if (live) setHtml(out);
    })();
    return () => {
      live = false;
    };
  }, [code, effectiveLang]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      showToast({ severity: "error", title: t("markdown.copied") });
      setTimeout(() => setCopied(false), 1200);
    } catch {
      showToast({ severity: "error", title: t("markdown.copyFailed") });
    }
  };

  return (
    <div className="group relative my-3 overflow-hidden rounded-md border border-border bg-[#22272e]">
      <div className="micro-label flex items-center justify-between border-b border-border px-3 py-1 text-muted-foreground">
        <span>{effectiveLang ?? (lang || "text")}</span>
        <Button variant="bare"
          onClick={copy}
          className="flex items-center gap-1 rounded px-1 py-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? t("markdown.copied") : t("markdown.copy")}
        </Button>
      </div>
      {html ? (
        <div
          className="overflow-x-auto px-3 py-2 text-xs [&_pre]:!bg-transparent [&_pre]:!p-0"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: `html` is shiki output — shiki escapes the source text, so this is rendered-highlight HTML, not user HTML
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre className="overflow-x-auto px-3 py-2 text-xs">
          <code className="font-mono">{code}</code>
        </pre>
      )}
    </div>
  );
}
