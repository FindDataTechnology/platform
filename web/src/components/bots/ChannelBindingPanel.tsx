// ChannelBindingPanel — "我的通知通道" on the /bots page (notification-channel-binding).
//
// A user binds a named channel — one of their bots + the chat they talk to it in
// — so a data-flow can notify them there. Backend: /api/channels CRUD (owner =
// the signed-in email); delivery goes through the platform owner-notify relay.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { showToast } from "@/components/ui/toast";
import {
  listChannels,
  bindChannel,
  unbindChannel,
  type Bot,
  type NotificationChannel,
} from "@platform/core";
import { Select } from "@/components/ui/select";

export function ChannelBindingPanel({ bots }: { bots: Bot[] }) {
  const { t } = useTranslation();
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [name, setName] = useState("");
  const [botId, setBotId] = useState("");
  const [chatKey, setChatKey] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setChannels(await listChannels());
    } catch (e) {
      showToast({ severity: "error", title: (e as Error).message });
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const add = async () => {
    if (!name.trim() || !botId || !chatKey.trim()) return;
    setBusy(true);
    try {
      await bindChannel({ name: name.trim(), botId, chatKey: chatKey.trim() });
      setName("");
      setChatKey("");
      await refresh();
    } catch (e) {
      showToast({ severity: "error", title: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (channelName: string) => {
    try {
      await unbindChannel(channelName);
      await refresh();
    } catch (e) {
      showToast({ severity: "error", title: (e as Error).message });
    }
  };

  return (
    <section className="flex flex-col gap-3" data-testid="channel-binding">
      <h2 className="text-sm font-medium text-foreground">{t("botsPage.channels.title")}</h2>
      <p className="text-xs text-muted-foreground">{t("botsPage.channels.hint")}</p>
      {loaded && channels.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {t("botsPage.channels.empty")}
        </div>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="channel-binding-list">
          {channels.map((c) => (
            <li
              key={c.name}
              className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm"
            >
              <span className="truncate">
                <span className="font-medium">{c.name}</span>{" "}
                <span className="text-muted-foreground">· {c.botId}</span>
              </span>
              <Button
                variant="ghost"
                onClick={() => remove(c.name)}
                aria-label={t("botsPage.channels.delete", { name: c.name })}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <Label>{t("botsPage.channels.name")}</Label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("botsPage.channels.namePlaceholder")}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label>{t("botsPage.channels.bot")}</Label>
          <Select unstyled
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={botId}
            onChange={(e) => setBotId(e.target.value)}
            aria-label={t("botsPage.channels.bot")}
          >
            <option value="">{t("botsPage.channels.botPlaceholder")}</option>
            {bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label>{t("botsPage.channels.chatKey")}</Label>
          <Input
            value={chatKey}
            onChange={(e) => setChatKey(e.target.value)}
            placeholder={t("botsPage.channels.chatKeyPlaceholder")}
          />
        </div>
        <Button
          onClick={add}
          disabled={busy || !name.trim() || !botId || !chatKey.trim()}
          data-testid="channel-bind"
        >
          <Plus className="mr-1 h-4 w-4" />
          {t("botsPage.channels.bind")}
        </Button>
      </div>
    </section>
  );
}
