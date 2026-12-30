/**
 * FACET markdown adapter — the one approved path for rendering markdown text.
 *
 *   import { Markdown } from "@finddatatechnology/facet-components/adapters/markdown";
 *
 * `react-markdown` (~36.2KB gzip) is an optional peer the host provides. The
 * adapter intentionally ships NO plugin set: the host decides which plugins a
 * surface needs (`remarkPlugins` / `rehypePlugins`), so a chat surface never
 * pays for math and a knowledge preview never pays for gfm unless it asks.
 * `rehype-raw` is never wired here — raw HTML in model output stays text, which
 * closes the XSS surface without a second sanitizer.
 *
 * Renderers (links, code blocks, tables) stay host-owned via `components`;
 * this wrapper only pins the markdown engine and the safe defaults.
 */

import ReactMarkdown, { type Options as ReactMarkdownOptions } from "react-markdown";

export interface MarkdownProps {
  /** Markdown source. */
  text?: string;
  children?: string;
  remarkPlugins?: ReactMarkdownOptions["remarkPlugins"];
  rehypePlugins?: ReactMarkdownOptions["rehypePlugins"];
  components?: ReactMarkdownOptions["components"];
  /** URL policy (e.g. a host `safeHref`); defaults to react-markdown's own. */
  urlTransform?: ReactMarkdownOptions["urlTransform"];
  className?: string;
  testId?: string;
}

export function Markdown({
  text,
  children,
  remarkPlugins,
  rehypePlugins,
  components,
  urlTransform,
  className,
  testId = "facet-markdown",
}: MarkdownProps) {
  const source = text ?? children ?? "";
  return (
    <div className={className} data-testid={testId}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
        urlTransform={urlTransform}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}

export default Markdown;
