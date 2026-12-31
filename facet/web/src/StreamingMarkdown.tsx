// facet-acp-conversation-surface 1.2 — streaming markdown, in the
// Orca/Hermes runtime form. One stable component position per text block:
// each model delta re-renders it with the accumulated text, so a streaming
// reply updates in place instead of flashing whole sections. Incremental
// updates are proven at the model level (mergeStreamChunk tests, 1.1);
// this face only shows the current text, never a rebuild of the transcript.

import { memo } from "react";
import { Markdown } from "@platform/core/shared/components/chat-kit/Markdown";

export interface StreamingMarkdownProps {
  /** The block's text so far — deltas append, the component stays mounted. */
  text: string;
  /** A turn with blocks still arriving (drives the live style only). */
  live?: boolean;
}

export const StreamingMarkdown = memo(function StreamingMarkdown({ text, live = false }: StreamingMarkdownProps) {
  return (
    <div
      data-testid="facet-streaming-markdown"
      data-streaming={live ? "true" : "false"}
      data-text-length={text.length}
      className={live ? "[&_*]:animate-none" : ""}
    >
      <Markdown text={text} />
    </div>
  );
});