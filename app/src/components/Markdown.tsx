// Markdown rendering for assistant text (task 4.1 lands the full renderer;
// this is the streaming-safe core the chat lane needs from day one):
// fenced code blocks render monospace with a background, everything else
// renders as paragraph text with simple heading/list emphasis. The parsing
// convention matches the other clients: fences are ``` blocks, and an
// `echarts` fence becomes a live chart (automate-nonweb-acceptance 1.2) —
// same contract as the web client's chat-chart-rendering.
//
// Inline links (openspec: align-app-markdown-links-and-shared-parsing): a
// `[text](href)` in body text renders as the SAME FileChip the artifact strip
// uses when core's fileLinkRef resolves the href to a workspace file, and as a
// tappable copy-to-clipboard run otherwise — a native app does not open
// arbitrary external links inline, so it matches the mini program's copy
// semantics. Hrefs only reach the renderer through core `safeHref`, so a
// javascript:/data: target stays inert literal text.

import { Text, View, StyleSheet, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import * as Clipboard from "expo-clipboard";
import { baseName, fileLinkRef, parseChartOption, safeHref, useChatStore } from "@platform/core";
import { type Palette, useThemedStyles } from "./palette";
import { ChartView } from "./ChartView";
import { FileChip } from "./FileChip";
import { parseInlineLinks, type InlineSegment } from "@/lib/markdown-inline";
import { chartOptionFromFence, tokenizeFences } from "@/lib/markdown-fences";

// One inline run. `standalone` marks the row layout: a file chip is a
// Pressable — a View — and a View cannot nest inside <Text>, so a line that
// carries a chip renders as a wrapping row of Text runs instead.
function InlineRun({ seg, standalone }: { seg: InlineSegment; standalone: boolean }) {
  const styles = useThemedStyles(makeStyles);
  if (seg.kind === "file") {
    return <FileChip name={seg.text || baseName(seg.fileRef.rel)} fileRef={seg.fileRef} />;
  }
  if (seg.kind === "code") {
    return <Text style={standalone ? [styles.base, styles.inlineCode] : styles.inlineCode}>{seg.text}</Text>;
  }
  if (seg.kind === "link") {
    return (
      <Text
        style={standalone ? [styles.base, styles.link] : styles.link}
        accessibilityRole="link"
        // The href already passed core safeHref in parseInlineLinks — this is
        // the one copy of a vetted target, never the raw model output.
        onPress={() => void Clipboard.setStringAsync(seg.href)}
      >
        {seg.text}
      </Text>
    );
  }
  return <Text style={standalone ? styles.base : undefined}>{seg.text}</Text>;
}

// A body line (paragraph or list item) with inline runs. Lines without a file
// link keep the original single <Text> — only a chip forces the row layout.
type MarkdownStyles = ReturnType<typeof makeStyles>;

function renderInline(
  body: string,
  key: string,
  workspace: string | null,
  styles: MarkdownStyles,
  prefix = "",
  textStyle?: StyleProp<TextStyle>,
  rowStyle?: StyleProp<ViewStyle>,
) {
  const segments = parseInlineLinks(body, { safeHref, fileRef: fileLinkRef, workspace });
  if (!segments.some((s) => s.kind === "file")) {
    return (
      <Text key={key} style={[styles.base, textStyle]}>
        {prefix}
        {segments.map((seg, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: inline runs are positional, never reordered
          <InlineRun key={i} seg={seg} standalone={false} />
        ))}
      </Text>
    );
  }
  return (
    <View key={key} style={[styles.inlineRow, rowStyle]}>
      {prefix ? <Text style={styles.base}>{prefix}</Text> : null}
      {segments.map((seg, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: inline runs are positional, never reordered
        <InlineRun key={i} seg={seg} standalone />
      ))}
    </View>
  );
}

function renderLine(line: string, key: string, workspace: string | null, styles: MarkdownStyles) {
  const heading = line.match(/^(#{1,4})\s+(.*)$/);
  if (heading) {
    const size = [20, 18, 16, 15][heading[1].length - 1];
    return (
      <Text key={key} style={[styles.base, { fontSize: size, fontWeight: "600", marginTop: 8 }]}>
        {heading[2]}
      </Text>
    );
  }
  if (/^\s*[-*]\s+/.test(line)) {
    return renderInline(line.replace(/^\s*[-*]\s+/, ""), key, workspace, styles, "• ", styles.listItem, styles.listItem);
  }
  if (/^\s*\d+\.\s+/.test(line)) {
    return renderInline(line.trim(), key, workspace, styles, "", styles.listItem, styles.listItem);
  }
  if (/^\s*\|.*\|\s*$/.test(line)) {
    // Table rows (spec: scrollable content): monospace keeps columns legible
    // in v1 — a native grid lands with the full renderer pass.
    return (
      <Text key={key} style={styles.tableRow} selectable>
        {line.trim()}
      </Text>
    );
  }
  if (!line.trim()) return <View key={key} style={styles.gap} />;
  return renderInline(line, key, workspace, styles);
}

export function Markdown({ text }: { text: string }) {
  const styles = useThemedStyles(makeStyles);
  // Read the workspace through the store so a re-bind re-renders the chips;
  // fileLinkRef resolves a relative href against it, exactly like the mini
  // program's chip.
  const workspace = useChatStore((s) => s.currentWorkspace);
  const parts: ReturnType<typeof renderLine>[] = [];
  tokenizeFences(text).forEach((token, i) => {
    if (token.kind === "code") {
      const option = chartOptionFromFence(token, parseChartOption);
      if (option) {
        // biome-ignore lint/suspicious/noArrayIndexKey: token index is the stable identity of a fence block
        parts.push(<ChartView key={`chart-${i}`} option={option} />);
        return;
      }
      parts.push(
        // biome-ignore lint/suspicious/noArrayIndexKey: token index is the stable identity of a code block
        <View key={`code-${i}`} style={styles.codeBlock}>
          <Text style={styles.code} selectable>
            {token.body.replace(/\n$/, "")}
          </Text>
        </View>,
      );
      return;
    }
    token.body.split("\n").forEach((line, j) => {
      parts.push(renderLine(line, `${i}-${j}`, workspace, styles));
    });
  });
  return <View style={styles.wrap}>{parts}</View>;
}

const makeStyles = (palette: Palette) =>
  StyleSheet.create({
  wrap: { gap: 0 },
  base: { fontSize: 15, lineHeight: 23, color: palette.ink },
  listItem: { paddingLeft: 12, paddingVertical: 1 },
  link: { color: palette.primary, textDecorationLine: "underline" },
  inlineRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center" },
  tableRow: { fontSize: 12.5, lineHeight: 18, color: palette.ink, fontFamily: "Menlo" },
  inlineCode: { fontFamily: "Menlo", fontSize: 13.5, backgroundColor: palette.codeBg },
  gap: { height: 6 },
  codeBlock: {
    backgroundColor: palette.codeBg,
    borderRadius: 8,
    padding: 10,
    marginVertical: 6,
    borderWidth: 1,
    borderColor: palette.line,
  },
  code: {
    fontFamily: "Menlo",
    fontSize: 13,
    lineHeight: 19,
    color: palette.ink,
  },
});
