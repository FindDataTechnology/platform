// Markdown surface. The parser (react-markdown + remark-gfm + the micromark/
// mdast stack behind them) is a separate chunk: it is only fetched when a
// message actually renders, so shell routes such as /abilities or /machines no
// longer pay ~100KB for a renderer they never use. Until it arrives the text is
// shown verbatim in the same typography — no empty box, no layout jump.
import { Suspense, lazy, memo } from "react";

const Engine = lazy(() => import("./markdown-engine").then((m) => ({ default: m.MarkdownEngine })));

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <Suspense
      fallback={
        <div className="whitespace-pre-wrap text-[15px] leading-7 text-foreground">{text}</div>
      }
    >
      <Engine text={text} />
    </Suspense>
  );
});
