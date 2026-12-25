// TopicPanel.tsx — 话题房间顶部的事项条 + OpenConnector 插件面板 (zhiyu-topics).
//
// Sits inside /zhiyu/:roomId only when room.kind === "topic". It owns status,
// tags/refs, pinned conclusions count, and the plugin edge adapters. Provider
// credentials stay in the internal OpenConnector service; this panel only
// selects an Action, renders a {{variable}} input template, and records runs.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@finddatatechnology/facet-components";
import {
  TopicSubscriptionsPanel,
  type SubscriptionMember,
  type TopicSubscription,
} from "@/components/zhiyu/TopicSubscriptionsPanel";

type TopicStatus = "open" | "resolved" | "archived";
type Direction = "outbound" | "inbound" | "both";

interface TopicMeta {
  id: string;
  title: string;
  ownerEmail: string;
  topicStatus: TopicStatus;
  tags: string[];
  refs: string[];
}

interface GmailTriggerConfig {
  includeDrafts?: boolean;
  includeSpamAndTrash?: boolean;
  labelNamesOrIds?: string[];
  maxMessagesPerPoll?: number;
  readStatus?: "All" | "Read" | "Unread";
  search?: string;
  sender?: string;
}

interface Plugin {
  id: string;
  roomId: string;
  name: string;
  provider: string;
  actionId: string;
  connectionName: string | null;
  direction: Direction;
  inputTemplate: Record<string, unknown> | null;
  config?: {
    autoInbound?: {
      triggerId?: string;
      fetchActionId?: string;
      fetchInputTemplate?: Record<string, unknown>;
      triggerConfig?: GmailTriggerConfig;
    };
  } | null;
  hasInboundToken: boolean;
  enabled: boolean;
  lastRunAt: number | null;
  lastStatus: string | null;
  lastDirection: "inbound" | "outbound" | null;
  lastError: string | null;
}

interface PluginRun {
  id: string;
  pluginId: string;
  direction: "inbound" | "outbound";
  status: string;
  seq: number | null;
  request: Record<string, unknown> | null;
  response: unknown;
  error: string | null;
  createdAt: number;
}

interface RunsState {
  state: "loading" | "ok" | "err";
  runs: PluginRun[];
  error?: string;
}

interface InputSchemaProperty {
  type?: string;
  description?: string;
  anyOf?: Array<{ type?: string }>;
}

interface ConnectorAction {
  id: string;
  service: string;
  name?: string;
  description?: string;
  operationType?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, InputSchemaProperty>;
    required?: string[];
  };
}

interface ConnectorStatus {
  configured: boolean;
  baseUrl?: string;
  reachable: boolean;
  error?: string;
  runtime?: string | null;
}

interface MintedInbound {
  pluginId: string;
  url: string;
  token: string;
}

async function jcall<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error ?? `HTTP ${r.status}`);
  return data as T;
}

const PRESETS = [
  { id: "gmail.send_email", key: "presetGmail" },
  { id: "slack.post_message", key: "presetSlack" },
  { id: "feishu_custom_bot.send_text_message", key: "presetFeishu" },
  { id: "netease_mail.send_email", key: "presetNetEase" },
] as const;

const GMAIL_INBOUND_PRESET = { id: "gmail.get_message", key: "presetGmailInbound" } as const;

function parseFilterLabels(raw: string): string[] {
  const out: string[] = [];
  for (const item of raw.split(/[\n,，、;；]+/)) {
    const label = item.trim();
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

const STATUS_STYLE: Record<TopicStatus, string> = {
  open: "bg-primary/12 text-primary",
  resolved: "bg-status-running/15 text-status-running",
  archived: "bg-muted text-muted-foreground",
};

function runDetail(run: PluginRun): string {
  if (run.error) return run.error;
  const value = run.response ?? run.request;
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 220 ? `${text.slice(0, 220)}…` : text;
}

function isEmailLike(key: string): boolean {
  return /email|recipient|^to$|replyto/i.test(key);
}

function isSubjectLike(key: string): boolean {
  return /subject|title/i.test(key);
}

function isMessageLike(key: string): boolean {
  return /body|text|message|content|digest|description/i.test(key);
}

function prefillTemplate(action: ConnectorAction): Record<string, unknown> {
  const props = action.inputSchema?.properties ?? {};
  const required = action.inputSchema?.required ?? [];
  const keys = (required.length > 0 ? required : Object.keys(props).slice(0, 5)).filter((k) => k in props || required.includes(k));
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const prop = props[key] ?? {};
    const typ = prop.type ?? prop.anyOf?.map((x) => x.type).find(Boolean) ?? "string";
    if (typ === "array") {
      out[key] = isEmailLike(key) ? ["{{ownerEmail}}"] : [];
    } else if (typ === "boolean") {
      out[key] = false;
    } else if (typ === "number" || typ === "integer") {
      out[key] = 0;
    } else if (isEmailLike(key)) {
      out[key] = "{{ownerEmail}}";
    } else if (isSubjectLike(key)) {
      out[key] = "[智语] {{title}}";
    } else if (isMessageLike(key)) {
      out[key] = "{{digest}}";
    } else if (/channel/i.test(key)) {
      out[key] = "C0123456789";
    } else {
      out[key] = key === "webhookUrl" || /url|uri|endpoint/i.test(key) ? "https://example.com/webhook" : "{{digest}}";
    }
  }
  return out;
}

export function TopicPanel({
  roomId,
  isOwner,
  refreshKey = 0,
  onJumpToSeq,
  onTopicUpdated,
}: {
  roomId: string;
  isOwner: boolean;
  refreshKey?: number;
  onJumpToSeq?: (seq: number) => void;
  onTopicUpdated?: () => void;
}) {
  const { t } = useTranslation();
  const [topic, setTopic] = useState<TopicMeta | null>(null);
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [conclusions, setConclusions] = useState<Array<{ seq: number; content: string; pinKind?: string | null }>>([]);
  const [members, setMembers] = useState<SubscriptionMember[]>([]);
  const [subscriptions, setSubscriptions] = useState<TopicSubscription[]>([]);
  const [panelOpen, setPanelOpen] = useState(false);
  const [conclusionsOpen, setConclusionsOpen] = useState(false);
  const [subsOpen, setSubsOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editRefs, setEditRefs] = useState("");
  const [exporting, setExporting] = useState(false);
  const [runsOpen, setRunsOpen] = useState<string[]>([]);
  const [runsByPlugin, setRunsByPlugin] = useState<Record<string, RunsState>>({});
  const [connector, setConnector] = useState<ConnectorStatus | null>(null);
  const [note, setNote] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Plugin | null>(null);
  // Outbound publish composer (zhiyu-topics iteration 10): pick a digest or a
  // pinned conclusion, preview the rendered connector input, edit recipients /
  // subject / body, then send the exact payload.
  const [publishPluginId, setPublishPluginId] = useState<string | null>(null);
  const [publishSeq, setPublishSeq] = useState("");
  const [publishInput, setPublishInput] = useState<Record<string, unknown> | null>(null);
  const [publishSource, setPublishSource] = useState<{ kind: string; seq: number | null; preview: string } | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishSending, setPublishSending] = useState(false);

  // Add-plugin form
  const [presetBusy, setPresetBusy] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<ConnectorAction[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedAction, setSelectedAction] = useState<ConnectorAction | null>(null);
  const [pluginName, setPluginName] = useState("");
  const [direction, setDirection] = useState<Direction>("outbound");
  const [autoInbound, setAutoInbound] = useState(false);
  const [gmailSender, setGmailSender] = useState("");
  const [gmailSearch, setGmailSearch] = useState("");
  const [gmailLabels, setGmailLabels] = useState("");
  const [gmailUnreadOnly, setGmailUnreadOnly] = useState(false);
  const [filterEditId, setFilterEditId] = useState<string | null>(null);
  const [filterSender, setFilterSender] = useState("");
  const [filterSearch, setFilterSearch] = useState("");
  const [filterLabels, setFilterLabels] = useState("");
  const [filterUnreadOnly, setFilterUnreadOnly] = useState(false);
  const [filterBusy, setFilterBusy] = useState(false);
  const [connectionName, setConnectionName] = useState("");
  const [templateText, setTemplateText] = useState("{}");
  const [attachBusy, setAttachBusy] = useState(false);
  const [mintedInbound, setMintedInbound] = useState<MintedInbound | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setNote(null);
      const out = await jcall<{
        topic: TopicMeta;
        plugins: Plugin[];
        conclusions: Array<{ seq: number; content: string; pinKind?: string | null }>;
        members?: SubscriptionMember[];
        subscriptions?: TopicSubscription[];
      }>("GET", `/api/zhiyu/topics/${encodeURIComponent(roomId)}`);
      setTopic(out.topic);
      setPlugins(out.plugins ?? []);
      setConclusions(out.conclusions ?? []);
      setMembers(out.members ?? []);
      setSubscriptions(out.subscriptions ?? []);
    } catch (err) {
      setNote({ kind: "err", text: (err as Error).message });
    }
  }, [roomId]);

  const loadConnector = useCallback(async () => {
    try {
      setConnector(await jcall<ConnectorStatus>("GET", "/api/zhiyu/connectors/status"));
    } catch {
      setConnector(null);
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey is the explicit re-read trigger when a pin changes in the room page
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  useEffect(() => {
    void loadConnector();
  }, [loadConnector]);

  const openEdit = () => {
    if (!topic) return;
    setEditTitle(topic.title || "");
    setEditTags((topic.tags || []).join(", "));
    setEditRefs((topic.refs || []).join(", "));
    setEditOpen(true);
    setNote(null);
  };

  const saveTopicMeta = async () => {
    if (!topic) return;
    const title = editTitle.trim();
    if (!title) {
      setNote({ kind: "err", text: t("zhiyu.topics.form.titleRequired") });
      return;
    }
    setBusy("edit");
    setNote(null);
    try {
      await jcall("PATCH", `/api/zhiyu/topics/${encodeURIComponent(roomId)}`, {
        title,
        tags: editTags.trim(),
        refs: editRefs.trim(),
      });
      await load();
      onTopicUpdated?.();
      setEditOpen(false);
      setNote({ kind: "ok", text: t("zhiyu.topics.panel.topicSaved") });
      window.dispatchEvent(new CustomEvent("zhiyu:topics-changed"));
    } catch (err) {
      setNote({ kind: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const exportMarkdown = async () => {
    if (!topic) return;
    setExporting(true);
    setNote(null);
    try {
      const res = await fetch(`/api/zhiyu/topics/${encodeURIComponent(roomId)}/export?download=1`);
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? `HTTP ${res.status}`);
      }
      const text = await res.text();
      const safe = String(topic.title || "topic")
        .replace(/[\\/:*?"<>|\r\n]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60);
      const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${safe || "topic"}-${roomId}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setNote({ kind: "ok", text: t("zhiyu.topics.panel.exported") });
    } catch (err) {
      setNote({ kind: "err", text: (err as Error).message });
    } finally {
      setExporting(false);
    }
  };

  const patchStatus = async (status: TopicStatus) => {
    setBusy(`status:${status}`);
    setNote(null);
    try {
      await jcall("PATCH", `/api/zhiyu/topics/${encodeURIComponent(roomId)}`, { status });
      await load();
      setNote({ kind: "ok", text: t("zhiyu.topics.panel.statusSaved") });
      window.dispatchEvent(new CustomEvent("zhiyu:topics-changed"));
    } catch (err) {
      setNote({ kind: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const chooseAction = async (actionId: string, opts: { preset?: boolean; autoInboundPreset?: boolean } = {}) => {
    setPresetBusy(actionId);
    setNote(null);
    try {
      const out = await jcall<{ action: ConnectorAction }>("GET", `/api/zhiyu/connectors/actions/${encodeURIComponent(actionId)}`);
      setSelectedAction(out.action);
      setAutoInbound(Boolean(opts.autoInboundPreset && out.action.service === "gmail"));
      if (opts.autoInboundPreset) {
        setPluginName(t("zhiyu.topics.panel.presetGmailInbound"));
        setDirection("inbound");
        setTemplateText("{}");
        setGmailSender("");
        setGmailSearch("");
        setGmailLabels("");
        setGmailUnreadOnly(false);
      } else {
        setPluginName(out.action.service ? `${out.action.service} · ${out.action.id.split(".").pop()}` : out.action.id);
        setTemplateText(JSON.stringify(prefillTemplate(out.action), null, 2));
        if (opts.preset) setDirection("outbound");
        else if (autoInbound) setDirection("outbound");
      }
    } catch (err) {
      setNote({ kind: "err", text: (err as Error).message });
    } finally {
      setPresetBusy(null);
    }
  };

  const searchActions = async () => {
    const q = searchQuery.trim();
    if (!q) return;
    setSearching(true);
    setNote(null);
    try {
      const out = await jcall<{ actions: ConnectorAction[] }>(
        "GET",
        `/api/zhiyu/connectors/actions?q=${encodeURIComponent(q)}&limit=12`,
      );
      setSearchResults(out.actions ?? []);
    } catch (err) {
      setSearchResults([]);
      setNote({ kind: "err", text: (err as Error).message });
    } finally {
      setSearching(false);
    }
  };

  const attach = async () => {
    if (!selectedAction) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(templateText || "{}");
    } catch {
      setNote({ kind: "err", text: t("zhiyu.topics.panel.templateInvalid") });
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      setNote({ kind: "err", text: t("zhiyu.topics.panel.templateObject") });
      return;
    }
    setAttachBusy(true);
    setNote(null);
    try {
      const gmailLabelsList = parseFilterLabels(gmailLabels);
      const gmailTriggerConfig: GmailTriggerConfig = {
        maxMessagesPerPoll: 20,
        readStatus: gmailUnreadOnly ? "Unread" : "All",
        ...(gmailSender.trim() ? { sender: gmailSender.trim() } : {}),
        ...(gmailSearch.trim() ? { search: gmailSearch.trim() } : {}),
        ...(gmailLabelsList.length ? { labelNamesOrIds: gmailLabelsList } : {}),
      };
      const config =
        autoInbound && selectedAction.service === "gmail"
          ? {
              autoInbound: {
                triggerId: "gmail.on_message_received",
                triggerConfig: gmailTriggerConfig,
                fetchActionId: selectedAction.id,
                fetchInputTemplate: { messageId: "{{event.messageId}}" },
              },
            }
          : undefined;
      const out = await jcall<{ plugin: Plugin; inboundToken?: string; inboundUrl?: string }>(
        "POST",
        `/api/zhiyu/topics/${encodeURIComponent(roomId)}/plugins`,
        {
          name: pluginName.trim(),
          actionId: selectedAction.id,
          connectionName: connectionName.trim() || null,
          direction,
          inputTemplate: parsed,
          ...(config ? { config } : {}),
        },
      );
      setPlugins((prev) => [...prev, out.plugin]);
      await load();
      if (out.inboundToken && out.inboundUrl) {
        setMintedInbound({ pluginId: out.plugin.id, url: out.inboundUrl, token: out.inboundToken });
      }
      setSelectedAction(null);
      setSearchResults([]);
      setSearchQuery("");
      setPluginName("");
      setConnectionName("");
      setTemplateText("{}");
      setDirection("outbound");
      setAutoInbound(false);
      setGmailSender("");
      setGmailSearch("");
      setGmailLabels("");
      setGmailUnreadOnly(false);
      setNote({ kind: "ok", text: t("zhiyu.topics.panel.attached") });
      window.dispatchEvent(new CustomEvent("zhiyu:topics-changed"));
    } catch (err) {
      setNote({ kind: "err", text: (err as Error).message });
    } finally {
      setAttachBusy(false);
    }
  };

  const runPlugin = async (plugin: Plugin) => {
    setBusy(`run:${plugin.id}`);
    setNote(null);
    try {
      await jcall("POST", `/api/zhiyu/topics/${encodeURIComponent(roomId)}/plugins/${encodeURIComponent(plugin.id)}/run`, {});
      await load();
      if (runsOpen.includes(plugin.id)) await loadRuns(plugin.id);
      setNote({ kind: "ok", text: t("zhiyu.topics.panel.runOk", { name: plugin.name }) });
      window.dispatchEvent(new CustomEvent("zhiyu:topics-changed"));
    } catch (err) {
      await load();
      if (runsOpen.includes(plugin.id)) await loadRuns(plugin.id);
      setNote({ kind: "err", text: `${t("zhiyu.topics.panel.runFailed", { name: plugin.name })}: ${(err as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  const previewPlugin = async (plugin: Plugin, seq: string) => {
    setPublishLoading(true);
    setPublishError(null);
    setPublishSource(null);
    try {
      const out = await jcall<{
        input: Record<string, unknown>;
        seq: number | null;
        source: { kind: string; seq: number | null; preview: string };
      }>(
        "POST",
        `/api/zhiyu/topics/${encodeURIComponent(roomId)}/plugins/${encodeURIComponent(plugin.id)}/preview`,
        seq ? { seq: Number(seq) } : {},
      );
      setPublishInput(out.input ?? {});
      setPublishSource(out.source ?? null);
    } catch (err) {
      setPublishInput(null);
      setPublishError((err as Error).message);
    } finally {
      setPublishLoading(false);
    }
  };

  const openPublish = (plugin: Plugin) => {
    if (publishPluginId === plugin.id) {
      setPublishPluginId(null);
      setPublishSeq("");
      setPublishInput(null);
      setPublishSource(null);
      setPublishError(null);
      return;
    }
    setPublishPluginId(plugin.id);
    setPublishSeq("");
    setPublishInput(null);
    setPublishError(null);
    setNote(null);
    void previewPlugin(plugin, "");
  };

  const changePublishSeq = (plugin: Plugin, seq: string) => {
    setPublishSeq(seq);
    void previewPlugin(plugin, seq);
  };

  const updatePublishField = (key: string, value: unknown) => {
    setPublishInput((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const parsePublishList = (raw: string): string[] =>
    raw
      .split(/[\n,，]+/)
      .map((v) => v.trim())
      .filter(Boolean);

  const sendPublished = async (plugin: Plugin) => {
    if (!publishInput) return;
    setPublishSending(true);
    setPublishError(null);
    setNote(null);
    try {
      await jcall("POST", `/api/zhiyu/topics/${encodeURIComponent(roomId)}/plugins/${encodeURIComponent(plugin.id)}/run`, {
        ...(publishSeq ? { seq: Number(publishSeq) } : {}),
        input: publishInput,
      });
      await load();
      if (runsOpen.includes(plugin.id)) await loadRuns(plugin.id);
      setPublishPluginId(null);
      setPublishSeq("");
      setPublishInput(null);
      setPublishSource(null);
      setNote({ kind: "ok", text: t("zhiyu.topics.panel.publish.sent", { name: plugin.name }) });
      window.dispatchEvent(new CustomEvent("zhiyu:topics-changed"));
    } catch (err) {
      await load();
      if (runsOpen.includes(plugin.id)) await loadRuns(plugin.id);
      setPublishError(t("zhiyu.topics.panel.publish.sendFailed", { error: (err as Error).message }));
    } finally {
      setPublishSending(false);
    }
  };

  const loadRuns = async (pluginId: string) => {
    setRunsByPlugin((prev) => ({ ...prev, [pluginId]: { state: "loading", runs: prev[pluginId]?.runs ?? [] } }));
    try {
      const out = await jcall<{ runs: PluginRun[] }>(
        "GET",
        `/api/zhiyu/topics/${encodeURIComponent(roomId)}/plugins/${encodeURIComponent(pluginId)}/runs?limit=10`,
      );
      setRunsByPlugin((prev) => ({ ...prev, [pluginId]: { state: "ok", runs: out.runs ?? [] } }));
    } catch (err) {
      setRunsByPlugin((prev) => ({
        ...prev,
        [pluginId]: { state: "err", runs: [], error: (err as Error).message },
      }));
    }
  };

  const toggleRuns = (pluginId: string) => {
    if (runsOpen.includes(pluginId)) {
      setRunsOpen((prev) => prev.filter((x) => x !== pluginId));
      return;
    }
    setRunsOpen((prev) => [...prev, pluginId]);
    void loadRuns(pluginId);
  };

  const pollPlugin = async (plugin: Plugin) => {
    setBusy(`poll:${plugin.id}`);
    setNote(null);
    try {
      const out = await jcall<{ fetched?: number; ingested?: number; duplicates?: number; filtered?: number }>(
        "POST",
        `/api/zhiyu/topics/${encodeURIComponent(roomId)}/plugins/${encodeURIComponent(plugin.id)}/poll`,
        {},
      );
      await load();
      if (runsOpen.includes(plugin.id)) await loadRuns(plugin.id);
      setNote({
        kind: "ok",
        text: t("zhiyu.topics.panel.pollResult", {
          fetched: out.fetched ?? 0,
          ingested: out.ingested ?? 0,
          duplicates: out.duplicates ?? 0,
          filtered: out.filtered ?? 0,
        }),
      });
      window.dispatchEvent(new CustomEvent("zhiyu:topics-changed"));
    } catch (err) {
      await load();
      if (runsOpen.includes(plugin.id)) await loadRuns(plugin.id);
      setNote({ kind: "err", text: `${t("zhiyu.topics.panel.pollFailed")}: ${(err as Error).message}` });
    } finally {
      setBusy(null);
    }
  };

  const togglePlugin = async (plugin: Plugin) => {
    setBusy(`toggle:${plugin.id}`);
    setNote(null);
    try {
      const out = await jcall<{ plugin: Plugin }>(
        "PATCH",
        `/api/zhiyu/topics/${encodeURIComponent(roomId)}/plugins/${encodeURIComponent(plugin.id)}`,
        { enabled: !plugin.enabled },
      );
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? out.plugin : p)));
    } catch (err) {
      setNote({ kind: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const rotateInbound = async (plugin: Plugin) => {
    setBusy(`rotate:${plugin.id}`);
    setNote(null);
    try {
      const out = await jcall<{ plugin: Plugin; inboundToken: string; inboundUrl: string }>(
        "POST",
        `/api/zhiyu/topics/${encodeURIComponent(roomId)}/plugins/${encodeURIComponent(plugin.id)}/inbound-token/rotate`,
        {},
      );
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? out.plugin : p)));
      setMintedInbound({ pluginId: plugin.id, url: out.inboundUrl, token: out.inboundToken });
      setCopied(false);
    } catch (err) {
      setNote({ kind: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const deletePlugin = async (plugin: Plugin) => {
    setBusy(`delete:${plugin.id}`);
    setNote(null);
    try {
      await jcall("DELETE", `/api/zhiyu/topics/${encodeURIComponent(roomId)}/plugins/${encodeURIComponent(plugin.id)}`);
      setPlugins((prev) => prev.filter((p) => p.id !== plugin.id));
      if (mintedInbound?.pluginId === plugin.id) setMintedInbound(null);
      window.dispatchEvent(new CustomEvent("zhiyu:topics-changed"));
    } catch (err) {
      setNote({ kind: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const gmailFilterSummary = (plugin: Plugin): string => {
    const cfg = plugin.config?.autoInbound?.triggerConfig;
    if (!cfg) return "";
    const bits: string[] = [];
    if (cfg.sender?.trim()) bits.push(t("zhiyu.topics.panel.filterBadgeSender", { value: cfg.sender.trim() }));
    if (cfg.search?.trim()) bits.push(t("zhiyu.topics.panel.filterBadgeSearch", { value: cfg.search.trim() }));
    if (Array.isArray(cfg.labelNamesOrIds) && cfg.labelNamesOrIds.length > 0) {
      bits.push(t("zhiyu.topics.panel.filterBadgeLabels", { value: cfg.labelNamesOrIds.join(", ") }));
    }
    if (cfg.readStatus === "Unread") bits.push(t("zhiyu.topics.panel.filterBadgeUnread"));
    return bits.join(" · ");
  };

  const startEditFilter = (plugin: Plugin) => {
    const cfg = plugin.config?.autoInbound?.triggerConfig ?? {};
    setFilterEditId(plugin.id);
    setFilterSender(typeof cfg.sender === "string" ? cfg.sender : "");
    setFilterSearch(typeof cfg.search === "string" ? cfg.search : "");
    setFilterLabels(Array.isArray(cfg.labelNamesOrIds) ? cfg.labelNamesOrIds.join(", ") : "");
    setFilterUnreadOnly(cfg.readStatus === "Unread");
    setNote(null);
  };

  const saveFilter = async (plugin: Plugin) => {
    const auto = plugin.config?.autoInbound;
    if (!auto) return;
    const previous =
      auto.triggerConfig && typeof auto.triggerConfig === "object" && !Array.isArray(auto.triggerConfig) ? auto.triggerConfig : {};
    const next: GmailTriggerConfig = {
      ...previous,
      maxMessagesPerPoll: typeof previous.maxMessagesPerPoll === "number" ? previous.maxMessagesPerPoll : 20,
      readStatus: filterUnreadOnly ? "Unread" : "All",
    };
    delete next.sender;
    delete next.search;
    delete next.labelNamesOrIds;
    if (filterSender.trim()) next.sender = filterSender.trim();
    if (filterSearch.trim()) next.search = filterSearch.trim();
    const labels = parseFilterLabels(filterLabels);
    if (labels.length > 0) next.labelNamesOrIds = labels;
    setFilterBusy(true);
    setNote(null);
    try {
      const out = await jcall<{ plugin: Plugin }>(
        "PATCH",
        `/api/zhiyu/topics/${encodeURIComponent(roomId)}/plugins/${encodeURIComponent(plugin.id)}`,
        { config: { ...(plugin.config ?? {}), autoInbound: { ...auto, triggerConfig: next } } },
      );
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? out.plugin : p)));
      setFilterEditId(null);
      setNote({ kind: "ok", text: t("zhiyu.topics.panel.filterSaved") });
    } catch (err) {
      setNote({ kind: "err", text: (err as Error).message });
    } finally {
      setFilterBusy(false);
    }
  };

  const copyMinted = async () => {
    if (!mintedInbound) return;
    try {
      await navigator.clipboard.writeText(mintedInbound.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  if (!topic) return null;
  const status = (topic.topicStatus || "open") as TopicStatus;
  const connectorLabel = !connector
    ? t("zhiyu.topics.panel.connector.checking")
    : !connector.configured
      ? t("zhiyu.topics.panel.connector.unconfigured")
      : connector.reachable
        ? t("zhiyu.topics.panel.connector.connected", { url: connector.baseUrl || "" })
        : t("zhiyu.topics.panel.connector.unreachable", { error: connector.error || "" });

  return (
    <div className="border-b border-border/70 bg-muted/20 px-4 py-2 text-xs" data-testid="zhiyu-topic-panel">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[status]}`} data-testid="zhiyu-topic-status">
          {t(`zhiyu.topics.status.${status}`)}
        </span>
        <span className="font-medium text-foreground">{t("zhiyu.topics.panel.topicLabel")}</span>
        {(topic.tags || []).map((tag) => (
          <span key={tag} className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            #{tag}
          </span>
        ))}
        {(topic.refs || []).slice(0, 3).map((ref) => (
          <span key={ref} className="max-w-[220px] truncate rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground" title={ref}>
            {ref}
          </span>
        ))}
        <button
          type="button"
          onClick={() => setConclusionsOpen((v) => !v)}
          aria-expanded={conclusionsOpen}
          className={`rounded border px-2 py-1 text-[11px] ${
            conclusionsOpen
              ? "border-primary/50 bg-primary/10 font-medium text-primary"
              : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
          }`}
          data-testid="zhiyu-topic-conclusions-toggle"
        >
          {t("zhiyu.topics.panel.conclusionsCount", { n: conclusions.length })}
        </button>
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {isOwner ? (
            <button
              type="button"
              onClick={() => (editOpen ? setEditOpen(false) : openEdit())}
              aria-expanded={editOpen}
              className="inline-flex min-h-7 items-center rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground hover:bg-muted"
              data-testid="zhiyu-topic-edit-open"
            >
              {t("zhiyu.topics.panel.edit")}
            </button>
          ) : null}
          <button
            type="button"
            disabled={exporting}
            onClick={() => void exportMarkdown()}
            className="inline-flex min-h-7 items-center rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
            data-testid="zhiyu-topic-export"
          >
            {exporting ? t("zhiyu.topics.panel.exporting") : t("zhiyu.topics.panel.export")}
          </button>
          {isOwner ? (
            <>
              {status !== "open" ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void patchStatus("open")}
                  className="rounded border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
                  data-testid="zhiyu-topic-reopen"
                >
                  {t("zhiyu.topics.panel.reopen")}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void patchStatus("resolved")}
                  className="rounded border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
                  data-testid="zhiyu-topic-resolve"
                >
                  {t("zhiyu.topics.panel.resolve")}
                </button>
              )}
              {status !== "archived" ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void patchStatus("archived")}
                  className="rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                  data-testid="zhiyu-topic-archive"
                >
                  {t("zhiyu.topics.panel.archive")}
                </button>
              ) : null}
            </>
          ) : null}
          <button
            type="button"
            onClick={() => setSubsOpen((v) => !v)}
            aria-expanded={subsOpen}
            className="rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground hover:bg-muted"
            data-testid="zhiyu-topic-subs-toggle"
          >
            {t("zhiyu.topics.panel.subscriptions", { n: subscriptions.length })}
          </button>
          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            aria-expanded={panelOpen}
            className="rounded border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-muted"
            data-testid="zhiyu-topic-plugins-toggle"
          >
            {t("zhiyu.topics.panel.plugins", { n: plugins.length })}
          </button>
        </span>
      </div>

      {editOpen && isOwner ? (
        <div className="mt-2 space-y-2 rounded-md border border-border bg-card p-3" data-testid="zhiyu-topic-edit-panel">
          <div className="font-medium text-foreground">{t("zhiyu.topics.panel.editTitle")}</div>
          <label className="block space-y-1">
            <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.form.title")}</span>
            <input
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder={t("zhiyu.topics.form.titlePlaceholder")}
              className="h-8 w-full rounded border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="zhiyu-topic-edit-title"
            />
          </label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.form.tags")}</span>
              <input
                value={editTags}
                onChange={(e) => setEditTags(e.target.value)}
                placeholder={t("zhiyu.topics.form.tagsPlaceholder")}
                className="h-8 w-full rounded border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-testid="zhiyu-topic-edit-tags"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.form.refs")}</span>
              <input
                value={editRefs}
                onChange={(e) => setEditRefs(e.target.value)}
                placeholder={t("zhiyu.topics.form.refsPlaceholder")}
                className="h-8 w-full rounded border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-testid="zhiyu-topic-edit-refs"
              />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setEditOpen(false);
                setNote(null);
              }}
              className="inline-flex min-h-7 items-center rounded border border-border px-3 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              data-testid="zhiyu-topic-edit-cancel"
            >
              {t("zhiyu.topics.form.cancel")}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void saveTopicMeta()}
              className="inline-flex min-h-7 items-center rounded bg-primary px-3 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              data-testid="zhiyu-topic-edit-save"
            >
              {busy === "edit" ? t("zhiyu.topics.form.submitting") : t("zhiyu.topics.panel.saveTopic")}
            </button>
          </div>
        </div>
      ) : null}

      {note ? (
        <div className={`mt-2 rounded px-2 py-1 text-[11px] ${note.kind === "err" ? "bg-status-failed/10 text-status-failed" : "bg-status-running/10 text-status-running"}`} data-testid="zhiyu-topic-note">
          {note.text}
        </div>
      ) : null}

      {conclusionsOpen ? (
        <div className="mt-2 space-y-2 rounded-md border border-border bg-card p-3" data-testid="zhiyu-topic-conclusions-panel">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">{t("zhiyu.topics.panel.conclusionsTitle")}</span>
            <span className="text-[10px] text-muted-foreground">{t("zhiyu.topics.panel.conclusionsHint")}</span>
          </div>
          {conclusions.length === 0 ? (
            <p className="text-[11px] text-muted-foreground" data-testid="zhiyu-conclusions-empty">
              {t("zhiyu.topics.panel.conclusionsEmpty")}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {conclusions.map((c) => {
                const flat = String(c.content ?? "").replace(/\s+/g, " ").trim();
                const excerpt = flat.length > 220 ? `${flat.slice(0, 220)}…` : flat;
                return (
                  <li key={c.seq}>
                    <button
                      type="button"
                      onClick={() => onJumpToSeq?.(c.seq)}
                      className="flex w-full items-start gap-2 rounded border border-border/70 bg-background px-2.5 py-2 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid={`zhiyu-conclusion-${c.seq}`}
                    >
                      <span className="shrink-0 rounded bg-primary/12 px-1.5 py-1 text-[10px] font-medium text-primary">
                        {t(c.pinKind === "important" ? "zhiyu.topics.badgeImportant" : "zhiyu.topics.badgeConclusion")}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block whitespace-pre-wrap break-words text-[11px] leading-relaxed text-foreground">
                          {excerpt || `#${c.seq}`}
                        </span>
                        <span className="mt-1 block text-[10px] text-muted-foreground">seq {c.seq}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}

      {panelOpen ? (
        <div className="mt-2 space-y-3 rounded-md border border-border bg-card p-3" data-testid="zhiyu-topic-plugins-panel">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">{t("zhiyu.topics.panel.pluginsTitle")}</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] ${
                connector?.reachable ? "bg-status-running/15 text-status-running" : "bg-muted text-muted-foreground"
              }`}
              data-testid="zhiyu-connector-status"
            >
              {connectorLabel}
            </span>
            {connector?.reachable && connector.baseUrl ? (
              <a
                href={connector.baseUrl}
                target="_blank"
                rel="noreferrer"
                className="text-[10px] text-primary underline-offset-2 hover:underline"
              >
                {t("zhiyu.topics.panel.connector.openConsole")}
              </a>
            ) : null}
          </div>

          {plugins.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.pluginsEmpty")}</p>
          ) : (
            <ul className="space-y-2">
              {plugins.map((plugin) => (
                <li key={plugin.id} className="rounded-md border border-border/80 bg-background px-2.5 py-2" data-testid={`zhiyu-plugin-${plugin.id}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{plugin.name || plugin.actionId}</span>
                    <code className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">{plugin.actionId}</code>
                    <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t(`zhiyu.topics.direction.${plugin.direction}`)}
                    </span>
                    {plugin.config?.autoInbound?.triggerId ? (
                      <span
                        className="rounded border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary"
                        data-testid={`zhiyu-plugin-auto-badge-${plugin.id}`}
                      >
                        {t("zhiyu.topics.panel.autoInbound")} · {plugin.config.autoInbound.triggerId}
                      </span>
                    ) : null}
                    {plugin.connectionName ? (
                      <span className="text-[10px] text-muted-foreground">
                        {t("zhiyu.topics.panel.connectionLabel", { name: plugin.connectionName })}
                      </span>
                    ) : null}
                    <span
                      className={`ml-auto text-[10px] ${
                        plugin.lastStatus === "failed" ? "text-status-failed" : plugin.lastStatus === "ok" ? "text-status-running" : "text-muted-foreground"
                      }`}
                    >
                      {plugin.lastStatus
                        ? plugin.lastStatus === "ok"
                          ? plugin.lastDirection === "inbound"
                            ? t("zhiyu.topics.panel.lastStatus.inboundOk")
                            : t("zhiyu.topics.panel.lastStatus.outboundOk")
                          : plugin.lastDirection === "inbound"
                            ? t("zhiyu.topics.panel.lastStatus.inboundFailed")
                            : t("zhiyu.topics.panel.lastStatus.outboundFailed")
                        : t("zhiyu.topics.panel.lastStatus.never")}
                    </span>
                  </div>
                  {plugin.config?.autoInbound?.triggerId && gmailFilterSummary(plugin) ? (
                    <div
                      className="mt-1 break-words rounded bg-muted/50 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                      data-testid={`zhiyu-plugin-filter-${plugin.id}`}
                    >
                      {t("zhiyu.topics.panel.filterTitle")}: {gmailFilterSummary(plugin)}
                    </div>
                  ) : null}
                  {plugin.lastError ? (
                    <p className="mt-1 break-words text-[11px] text-status-failed">{plugin.lastError}</p>
                  ) : null}
                  {mintedInbound?.pluginId === plugin.id ? (
                    <div className="mt-2 rounded border border-status-running/40 bg-status-running/5 p-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-foreground">{t("zhiyu.topics.panel.inboundToken")}</span>
                        <button
                          type="button"
                          onClick={() => void copyMinted()}
                          className="inline-flex min-h-7 items-center rounded border border-border px-1.5 py-1 text-[10px] text-foreground hover:bg-muted"
                          data-testid="zhiyu-plugin-copy-inbound"
                        >
                          {copied ? t("zhiyu.topics.panel.copied") : t("zhiyu.topics.panel.copy")}
                        </button>
                      </div>
                      <code className="mt-1 block break-all rounded bg-background px-1.5 py-1 text-[10px] text-muted-foreground" data-testid="zhiyu-plugin-inbound-url">
                        {mintedInbound.url}
                      </code>
                      <p className="mt-1 text-[10px] text-muted-foreground">{t("zhiyu.topics.panel.inboundHint")}</p>
                    </div>
                  ) : plugin.hasInboundToken ? (
                    <p className="mt-1 text-[10px] text-muted-foreground">{t("zhiyu.topics.panel.inboundConfigured")}</p>
                  ) : null}
                  <div className="mt-2">
                    <button
                      type="button"
                      onClick={() => toggleRuns(plugin.id)}
                      aria-expanded={runsOpen.includes(plugin.id)}
                      className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                      data-testid={`zhiyu-plugin-runs-toggle-${plugin.id}`}
                    >
                      {runsOpen.includes(plugin.id) ? t("zhiyu.topics.panel.runsHide") : t("zhiyu.topics.panel.runs")}
                    </button>
                  </div>
                  {runsOpen.includes(plugin.id) ? (
                    <div className="mt-1.5 rounded border border-border/70 bg-muted/20 p-2" data-testid={`zhiyu-plugin-runs-${plugin.id}`}>
                      {runsByPlugin[plugin.id]?.state === "loading" ? (
                        <p className="text-[10px] text-muted-foreground">{t("zhiyu.topics.panel.runsLoading")}</p>
                      ) : runsByPlugin[plugin.id]?.state === "err" ? (
                        <p className="break-words text-[10px] text-status-failed">{runsByPlugin[plugin.id]?.error}</p>
                      ) : (runsByPlugin[plugin.id]?.runs?.length ?? 0) === 0 ? (
                        <p className="text-[10px] text-muted-foreground">{t("zhiyu.topics.panel.runsEmpty")}</p>
                      ) : (
                        <ul className="space-y-1">
                          {(runsByPlugin[plugin.id]?.runs ?? []).map((run) => (
                            <li key={run.id} className="rounded bg-background px-1.5 py-1 text-[10px]" data-testid={`zhiyu-run-${run.id}`}>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`rounded px-1 py-0.5 ${
                                    run.status === "ok" ? "bg-status-running/15 text-status-running" : "bg-status-failed/10 text-status-failed"
                                  }`}
                                >
                                  {run.status === "ok" ? t("zhiyu.topics.panel.runStatusOk") : t("zhiyu.topics.panel.runStatusFailed")}
                                </span>
                                <span className="text-muted-foreground">{t(`zhiyu.topics.direction.${run.direction}`)}</span>
                                {run.seq ? <span className="text-muted-foreground">seq {run.seq}</span> : null}
                                <span className="ml-auto text-muted-foreground">{new Date(run.createdAt).toLocaleString()}</span>
                              </div>
                              {runDetail(run) ? (
                                <p className={`mt-0.5 break-all ${run.error ? "text-status-failed" : "text-muted-foreground"}`}>{runDetail(run)}</p>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ) : null}
                  {isOwner ? (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {plugin.direction !== "inbound" ? (
                        <button
                          type="button"
                          disabled={busy !== null || !plugin.enabled}
                          onClick={() => void runPlugin(plugin)}
                          className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
                          data-testid={`zhiyu-plugin-run-${plugin.id}`}
                        >
                          {busy === `run:${plugin.id}` ? t("zhiyu.topics.panel.running") : t("zhiyu.topics.panel.run")}
                        </button>
                      ) : null}
                      {plugin.direction !== "inbound" ? (
                        <button
                          type="button"
                          disabled={busy !== null || !plugin.enabled || publishSending}
                          onClick={() => openPublish(plugin)}
                          aria-expanded={publishPluginId === plugin.id}
                          className="inline-flex min-h-7 items-center rounded border border-primary/50 bg-primary/5 px-2 py-1 text-[11px] text-primary hover:bg-primary/10 disabled:opacity-50"
                          data-testid={`zhiyu-plugin-publish-${plugin.id}`}
                        >
                          {publishPluginId === plugin.id
                            ? t("zhiyu.topics.panel.publish.close")
                            : t("zhiyu.topics.panel.publish.open")}
                        </button>
                      ) : null}
                      {plugin.config?.autoInbound?.triggerId && plugin.direction !== "outbound" ? (
                        <button
                          type="button"
                          disabled={busy !== null || !plugin.enabled}
                          onClick={() => void pollPlugin(plugin)}
                          className="inline-flex min-h-7 items-center rounded border border-primary/50 bg-primary/5 px-2 py-1 text-[11px] text-primary hover:bg-primary/10 disabled:opacity-50"
                          data-testid={`zhiyu-plugin-poll-${plugin.id}`}
                        >
                          {busy === `poll:${plugin.id}` ? t("zhiyu.topics.panel.polling") : t("zhiyu.topics.panel.pollNow")}
                        </button>
                      ) : null}
                      {plugin.provider === "gmail" && plugin.config?.autoInbound?.triggerId && plugin.direction !== "outbound" ? (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => (filterEditId === plugin.id ? setFilterEditId(null) : startEditFilter(plugin))}
                          className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
                          data-testid={`zhiyu-plugin-filter-edit-${plugin.id}`}
                        >
                          {filterEditId === plugin.id ? t("zhiyu.topics.panel.filterCancel") : t("zhiyu.topics.panel.filterEdit")}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void togglePlugin(plugin)}
                        className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                      >
                        {plugin.enabled ? t("zhiyu.topics.panel.disable") : t("zhiyu.topics.panel.enable")}
                      </button>
                      {plugin.direction !== "outbound" ? (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void rotateInbound(plugin)}
                          className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                        >
                          {t("zhiyu.topics.panel.rotate")}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => setDeleteTarget(plugin)}
                        className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-status-failed hover:bg-destructive/10 disabled:opacity-50"
                      >
                        {t("zhiyu.topics.panel.delete")}
                      </button>
                    </div>
                  ) : null}
                  {publishPluginId === plugin.id ? (
                    <div
                      className="mt-2 space-y-2 rounded border border-primary/30 bg-primary/5 p-2"
                      data-testid={`zhiyu-plugin-publish-form-${plugin.id}`}
                    >
                      <div className="text-[11px] font-medium text-foreground">
                        {t("zhiyu.topics.panel.publish.title")}
                      </div>
                      <p className="text-[10px] text-muted-foreground">{t("zhiyu.topics.panel.publish.hint")}</p>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-muted-foreground">
                          {t("zhiyu.topics.panel.publish.source")}
                        </span>
                        <select
                          value={publishSeq}
                          onChange={(e) => changePublishSeq(plugin, e.target.value)}
                          disabled={publishLoading || publishSending}
                          className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          data-testid={`zhiyu-publish-source-${plugin.id}`}
                        >
                          <option value="">{t("zhiyu.topics.panel.publish.sourceDigest")}</option>
                          {conclusions.map((c) => {
                            const excerpt = String(c.content || "").replace(/\s+/g, " ").trim().slice(0, 72);
                            const kindLabel = t(
                              c.pinKind === "important" ? "zhiyu.topics.badgeImportant" : "zhiyu.topics.badgeConclusion",
                            );
                            return (
                              <option key={c.seq} value={String(c.seq)}>
                                {t("zhiyu.topics.panel.publish.sourcePinned", { kind: kindLabel, seq: c.seq, preview: excerpt })}
                              </option>
                            );
                          })}
                        </select>
                      </label>
                      {publishSource?.preview ? (
                        <p
                          className="line-clamp-2 break-words rounded bg-background/70 px-1.5 py-1 text-[10px] text-muted-foreground"
                          data-testid={`zhiyu-publish-source-preview-${plugin.id}`}
                        >
                          {t("zhiyu.topics.panel.publish.sourcePreview", { preview: publishSource.preview })}
                        </p>
                      ) : null}
                      {publishError ? (
                        <p className="break-words text-[11px] text-status-failed" data-testid={`zhiyu-publish-error-${plugin.id}`}>
                          {publishError}
                        </p>
                      ) : null}
                      {publishLoading ? (
                        <p className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.publish.previewing")}</p>
                      ) : publishInput ? (
                        <>
                          <div className="text-[11px] font-medium text-foreground">
                            {t("zhiyu.topics.panel.publish.fields")}
                          </div>
                          {Object.keys(publishInput).length === 0 ? (
                            <p className="text-[10px] text-muted-foreground">
                              {t("zhiyu.topics.panel.publish.noFields")}
                            </p>
                          ) : (
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              {Object.entries(publishInput).map(([key, value]) => {
                                const isBool = typeof value === "boolean";
                                const isNum = typeof value === "number";
                                const isArr = Array.isArray(value);
                                const primitiveArr = isArr && (value as unknown[]).every((v) => typeof v !== "object" || v === null);
                                const isObj = value !== null && typeof value === "object" && !isArr;
                                const longText =
                                  typeof value === "string" &&
                                  (/body|message|text|content|digest|description/i.test(key) || value.length > 80);
                                const label = key;
                                const testId = `zhiyu-publish-field-${plugin.id}-${key}`;
                                if (isBool) {
                                  return (
                                    <label key={key} className="flex items-center gap-2 pt-4 text-[11px] text-foreground">
                                      <input
                                        type="checkbox"
                                        checked={Boolean(value)}
                                        onChange={(e) => updatePublishField(key, e.target.checked)}
                                        data-testid={testId}
                                      />
                                      {label}
                                    </label>
                                  );
                                }
                                if (isNum) {
                                  return (
                                    <label key={key} className="block space-y-1">
                                      <span className="text-[11px] text-muted-foreground">{label}</span>
                                      <input
                                        type="number"
                                        value={value}
                                        onChange={(e) => updatePublishField(key, Number(e.target.value))}
                                        className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        data-testid={testId}
                                      />
                                    </label>
                                  );
                                }
                                if (isArr && primitiveArr) {
                                  return (
                                    <label key={key} className="block space-y-1">
                                      <span className="text-[11px] text-muted-foreground">{label}</span>
                                      <input
                                        value={(value as unknown[]).map((v) => String(v ?? "")).join(", ")}
                                        onChange={(e) => updatePublishField(key, parsePublishList(e.target.value))}
                                        placeholder={t("zhiyu.topics.panel.publish.arrayHint")}
                                        className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        data-testid={testId}
                                      />
                                    </label>
                                  );
                                }
                                if (isObj || (isArr && !primitiveArr)) {
                                  return (
                                    <label key={key} className="block space-y-1 sm:col-span-2">
                                      <span className="text-[11px] text-muted-foreground">{label}</span>
                                      <pre className="overflow-x-auto rounded border border-border bg-card px-2 py-1 text-[10px] text-muted-foreground">
                                        {JSON.stringify(value, null, 2)}
                                      </pre>
                                    </label>
                                  );
                                }
                                return (
                                  <label key={key} className={`block space-y-1 ${longText ? "sm:col-span-2" : ""}`}>
                                    <span className="text-[11px] text-muted-foreground">{label}</span>
                                    {longText ? (
                                      <textarea
                                        value={String(value ?? "")}
                                        onChange={(e) => updatePublishField(key, e.target.value)}
                                        rows={5}
                                        className="w-full rounded border border-border bg-card px-2 py-1 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        data-testid={testId}
                                      />
                                    ) : (
                                      <input
                                        value={String(value ?? "")}
                                        onChange={(e) => updatePublishField(key, e.target.value)}
                                        className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        data-testid={testId}
                                      />
                                    )}
                                  </label>
                                );
                              })}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={publishSending || publishLoading}
                              onClick={() => void sendPublished(plugin)}
                              className="inline-flex min-h-7 items-center rounded bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                              data-testid={`zhiyu-plugin-publish-send-${plugin.id}`}
                            >
                              {publishSending
                                ? t("zhiyu.topics.panel.publish.sending")
                                : t("zhiyu.topics.panel.publish.send")}
                            </button>
                            <button
                              type="button"
                              disabled={publishSending}
                              onClick={() => openPublish(plugin)}
                              className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                            >
                              {t("zhiyu.topics.panel.publish.cancel")}
                            </button>
                          </div>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                  {filterEditId === plugin.id ? (
                    <div
                      className="mt-2 space-y-2 rounded border border-primary/30 bg-primary/5 p-2"
                      data-testid={`zhiyu-plugin-filter-form-${plugin.id}`}
                    >
                      <div className="text-[11px] font-medium text-foreground">{t("zhiyu.topics.panel.filterTitle")}</div>
                      <p className="text-[10px] text-muted-foreground">{t("zhiyu.topics.panel.filterHint")}</p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <label className="block space-y-1">
                          <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.filterSender")}</span>
                          <input
                            value={filterSender}
                            onChange={(e) => setFilterSender(e.target.value)}
                            placeholder={t("zhiyu.topics.panel.filterSenderPlaceholder")}
                            className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            data-testid="zhiyu-plugin-filter-edit-sender"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.filterLabels")}</span>
                          <input
                            value={filterLabels}
                            onChange={(e) => setFilterLabels(e.target.value)}
                            placeholder={t("zhiyu.topics.panel.filterLabelsPlaceholder")}
                            className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            data-testid="zhiyu-plugin-filter-edit-labels"
                          />
                        </label>
                      </div>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.filterSearch")}</span>
                        <input
                          value={filterSearch}
                          onChange={(e) => setFilterSearch(e.target.value)}
                          placeholder={t("zhiyu.topics.panel.filterSearchPlaceholder")}
                          className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          data-testid="zhiyu-plugin-filter-edit-search"
                        />
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px] text-foreground">
                        <input
                          type="checkbox"
                          checked={filterUnreadOnly}
                          onChange={(e) => setFilterUnreadOnly(e.target.checked)}
                          data-testid="zhiyu-plugin-filter-edit-unread"
                        />
                        <span>{t("zhiyu.topics.panel.filterUnreadOnly")}</span>
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          disabled={filterBusy}
                          onClick={() => void saveFilter(plugin)}
                          className="inline-flex min-h-7 items-center rounded bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                          data-testid="zhiyu-plugin-filter-save"
                        >
                          {filterBusy ? t("zhiyu.topics.panel.filterSaving") : t("zhiyu.topics.panel.filterSave")}
                        </button>
                        <button
                          type="button"
                          disabled={filterBusy}
                          onClick={() => setFilterEditId(null)}
                          className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
                          data-testid="zhiyu-plugin-filter-cancel"
                        >
                          {t("zhiyu.topics.panel.filterCancel")}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          {isOwner ? (
            <div className="space-y-2 border-t border-border/70 pt-3" data-testid="zhiyu-plugin-add">
              <div className="font-medium text-foreground">{t("zhiyu.topics.panel.addPlugin")}</div>
              <div className="flex flex-wrap gap-1.5">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={presetBusy !== null}
                    onClick={() => void chooseAction(preset.id, { preset: true })}
                    className={`rounded border px-2 py-1 text-[11px] disabled:opacity-50 ${
                      selectedAction?.id === preset.id && !autoInbound
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border text-foreground hover:bg-muted"
                    }`}
                    data-testid={`zhiyu-plugin-preset-${preset.id}`}
                  >
                    {presetBusy === preset.id ? "…" : t(`zhiyu.topics.panel.${preset.key}`)}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={presetBusy !== null}
                  onClick={() => void chooseAction(GMAIL_INBOUND_PRESET.id, { preset: true, autoInboundPreset: true })}
                  className={`rounded border px-2 py-1 text-[11px] disabled:opacity-50 ${
                    selectedAction?.id === GMAIL_INBOUND_PRESET.id && autoInbound
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border text-foreground hover:bg-muted"
                  }`}
                  data-testid={`zhiyu-plugin-preset-${GMAIL_INBOUND_PRESET.id}`}
                >
                  {presetBusy === GMAIL_INBOUND_PRESET.id ? "…" : t(`zhiyu.topics.panel.${GMAIL_INBOUND_PRESET.key}`)}
                </button>
              </div>
              <div className="flex gap-1.5">
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void searchActions();
                    }
                  }}
                  placeholder={t("zhiyu.topics.panel.searchPlaceholder")}
                  className="h-8 min-w-0 flex-1 rounded border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="zhiyu-plugin-search"
                />
                <button
                  type="button"
                  disabled={searching || !searchQuery.trim()}
                  onClick={() => void searchActions()}
                  className="rounded border border-border px-1.5 py-0 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
                >
                  {searching ? "…" : t("zhiyu.topics.panel.search")}
                </button>
              </div>
              {searchResults.length > 0 ? (
                <ul className="max-h-40 space-y-1 overflow-y-auto rounded border border-border/70 bg-background p-1">
                  {searchResults.map((a) => (
                    <li key={a.id}>
                      <button
                        type="button"
                        onClick={() => void chooseAction(a.id)}
                        className={`w-full rounded px-1.5 py-1 text-left text-[11px] hover:bg-muted ${
                          selectedAction?.id === a.id ? "bg-primary/10" : ""
                        }`}
                      >
                        <span className="font-mono text-foreground">{a.id}</span>
                        <span className="ml-1 text-muted-foreground">{a.description}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {selectedAction ? (
                <div className="space-y-2 rounded border border-border/70 bg-background p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-medium text-foreground">{t("zhiyu.topics.panel.selected")}</span>
                    <code className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">{selectedAction.id}</code>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAction(null);
                        setAutoInbound(false);
                      }}
                      className="ml-auto text-[10px] text-muted-foreground underline"
                    >
                      {t("zhiyu.topics.panel.clear")}
                    </button>
                  </div>
                  {selectedAction.description ? (
                    <p className="text-[11px] text-muted-foreground">{selectedAction.description}</p>
                  ) : null}
                  {autoInbound ? (
                    <p
                      className="rounded border border-primary/30 bg-primary/5 px-2 py-1 text-[11px] text-primary"
                      data-testid="zhiyu-plugin-auto-inbound-hint"
                    >
                      {t("zhiyu.topics.panel.autoInboundHint")}
                    </p>
                  ) : null}
                  {autoInbound && selectedAction.service === "gmail" ? (
                    <div className="space-y-2 rounded border border-border/70 bg-card p-2" data-testid="zhiyu-plugin-gmail-filter">
                      <div className="text-[11px] font-medium text-foreground">{t("zhiyu.topics.panel.filterTitle")}</div>
                      <p className="text-[10px] text-muted-foreground">{t("zhiyu.topics.panel.filterHint")}</p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <label className="block space-y-1">
                          <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.filterSender")}</span>
                          <input
                            value={gmailSender}
                            onChange={(e) => setGmailSender(e.target.value)}
                            placeholder={t("zhiyu.topics.panel.filterSenderPlaceholder")}
                            className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            data-testid="zhiyu-plugin-gmail-sender"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.filterLabels")}</span>
                          <input
                            value={gmailLabels}
                            onChange={(e) => setGmailLabels(e.target.value)}
                            placeholder={t("zhiyu.topics.panel.filterLabelsPlaceholder")}
                            className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            data-testid="zhiyu-plugin-gmail-labels"
                          />
                        </label>
                      </div>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.filterSearch")}</span>
                        <input
                          value={gmailSearch}
                          onChange={(e) => setGmailSearch(e.target.value)}
                          placeholder={t("zhiyu.topics.panel.filterSearchPlaceholder")}
                          className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          data-testid="zhiyu-plugin-gmail-search"
                        />
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px] text-foreground">
                        <input
                          type="checkbox"
                          checked={gmailUnreadOnly}
                          onChange={(e) => setGmailUnreadOnly(e.target.checked)}
                          data-testid="zhiyu-plugin-gmail-unread-only"
                        />
                        <span>{t("zhiyu.topics.panel.filterUnreadOnly")}</span>
                      </label>
                    </div>
                  ) : null}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="block space-y-1">
                      <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.name")}</span>
                      <input
                        value={pluginName}
                        onChange={(e) => setPluginName(e.target.value)}
                        className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        data-testid="zhiyu-plugin-name"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.directionLabel")}</span>
                      <select
                        value={direction}
                        onChange={(e) => {
                          const next = e.target.value as Direction;
                          setDirection(next);
                          if (next === "outbound") setAutoInbound(false);
                        }}
                        className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        data-testid="zhiyu-plugin-direction"
                      >
                        <option value="outbound">{t("zhiyu.topics.direction.outbound")}</option>
                        <option value="inbound">{t("zhiyu.topics.direction.inbound")}</option>
                        <option value="both">{t("zhiyu.topics.direction.both")}</option>
                      </select>
                    </label>
                  </div>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.connection")}</span>
                    <input
                      value={connectionName}
                      onChange={(e) => setConnectionName(e.target.value)}
                      placeholder={t("zhiyu.topics.panel.connectionPlaceholder")}
                      className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="zhiyu-plugin-connection"
                    />
                  </label>
                  {direction !== "inbound" ? (
                    <label className="block space-y-1">
                      <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.template")}</span>
                      <textarea
                        value={templateText}
                        onChange={(e) => setTemplateText(e.target.value)}
                        rows={5}
                        className="w-full resize-y rounded border border-border bg-card px-2 py-1 font-mono text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        data-testid="zhiyu-plugin-template"
                      />
                      <span className="block text-[10px] text-muted-foreground">{t("zhiyu.topics.panel.templateHint")}</span>
                    </label>
                  ) : null}
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={attachBusy}
                      onClick={() => void attach()}
                      className="rounded bg-primary px-3 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                      data-testid="zhiyu-plugin-attach"
                    >
                      {attachBusy ? t("zhiyu.topics.panel.attaching") : t("zhiyu.topics.panel.attach")}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="text-[10px] text-muted-foreground">{t("zhiyu.topics.panel.pickAction")}</p>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {subsOpen ? (
        <TopicSubscriptionsPanel
          roomId={roomId}
          isOwner={isOwner}
          members={members}
          subscriptions={subscriptions}
          archived={status === "archived"}
          onReload={load}
          onNote={setNote}
        />
      ) : null}
      <ConfirmDialog
        open={deleteTarget !== null}
        title={t("zhiyu.topics.panel.delete")}
        description={
          deleteTarget
            ? t("zhiyu.topics.panel.deleteConfirm", { name: deleteTarget.name })
            : undefined
        }
        confirmLabel={t("zhiyu.topics.panel.delete")}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        onConfirm={async () => {
          const plugin = deleteTarget;
          if (!plugin) return;
          await deletePlugin(plugin);
          setDeleteTarget(null);
        }}
        onCancel={() => setDeleteTarget(null)}
        pendingLabel={t("zhiyu.topics.panel.delete")}
        // facet-components 1.1.0 ConfirmDialog popup has z-index:auto below its z-70 overlay.
        style={{ zIndex: 80 }}
        testId="zhiyu-plugin-delete-confirm"
      />
    </div>
  );
}