// ── Message source-channel labels (us-zhiyu-message-dedup) ──────────────────
//
// Ingress lanes stamp every human message with the channel that truly carried
// it: `meta.source.channel = "im:<platform>" | "embed" | "link"`.
// A message that arrives through two lanes (IM bridge + website embed window)
// is stored once with the label of its real source channel; these helpers let
// the room stream and the embed window show that label next to the sender.

export function sourceChannelOf(meta: unknown): string {
  const source = (meta as { source?: { channel?: unknown } } | null | undefined)?.source;
  return typeof source?.channel === "string" ? source.channel.trim() : "";
}

export function sourceChannelLabel(
  meta: unknown,
  t: (key: string, vars?: Record<string, string>) => string,
): string {
  const channel = sourceChannelOf(meta);
  if (!channel) return "";
  if (channel.startsWith("im:")) {
    const platform = channel.slice(3).trim();
    return platform ? t("zhiyu.source.imPlatform", { platform }) : t("zhiyu.source.im");
  }
  if (channel === "embed" || channel === "link") return t(`zhiyu.source.${channel}`);
  return channel;
}