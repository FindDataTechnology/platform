// ChannelBindingSection — 通知通道 on the facet "我的发布" surface
// (notification-channel-binding, facet side).
//
// The channel store lives on the user's 壹座 cell (/api/channels). When facet is
// embedded inside 壹座 its same-origin proxy forwards this user's identity, so the
// endpoints resolve and the panel is fully usable. On the standalone facet host
// the cell API is unreachable — we degrade honestly to a link that sends the user
// to 壹座 to configure (never a broken panel, never a silently empty list).

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@platform/core/shared/components/ui/button";
import { Input } from "@platform/core/shared/components/ui/input";
import { Label } from "@platform/core/shared/components/ui/label";
import {
  listChannels,
  bindChannel,
  unbindChannel,
  listBots,
  type Bot,
  type NotificationChannel,
} from "@platform/core";

const PLATFORM_BOTS_URL = "https://platform.finddatatech.cloud/bots";

type State = "loading" | "ok" | "unavailable";

export function ChannelBindingSection() {
  const { t } = useTranslation();
  const [state, setState] = useState<State>("loading");
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [bots, setBots] = useState<Bot[]>([]);
  const [name, setName] = useState("");
  const [botId, setBotId] = useState("");
  const [chatKey, setChatKey] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [ch, b] = await Promise.all([listChannels(), listBots()]);
      setChannels(ch);
      setBots(b.bots);
      setState("ok");
    } catch {
      setState("unavailable");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const add = async () => {
    if (!name.trim() || !botId || !chatKey.trim()) return;
    setBusy(true);
    try {
      await bindChannel({ name: name.trim(), botId, chatKey: chatKey.trim() });
      setName("");
      setChatKey("");
      await refresh();
    } catch {
      setState("unavailable");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (channelName: string) => {
    try {
      await unbindChannel(channelName);
      await refresh();
    } catch {
      setState("unavailable");
    }
  };

  return (
    <section
      data-testid="facet-channel-binding"
      className="border border-border rounded-lg p-4 space-y-2"
    >
      <h2 className="font-medium text-foreground">{t("facetMine.channels.title")}</h2>
      <p className="text-xs text-muted-foreground">{t("facetMine.channels.hint")}</p>
      {state === "unavailable" ? (
        <p className="text-xs text-muted-foreground" data-testid="facet-channels-unavailable">
          {t("facetMine.channels.unavailable")}{" "}
          <a
            className="inline-flex min-h-7 items-center underline underline-offset-2 hover:text-foreground"
            href={PLATFORM_BOTS_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="facet-channels-goto-platform"
          >
            {t("facetMine.channels.gotoPlatform")}
          </a>
        </p>
      ) : state === "ok" ? (
        <>
          {channels.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("facetMine.channels.empty")}</p>
          ) : (
            <ul className="space-y-1" data-testid="facet-channel-list">
              {channels.map((c) => (
                <li key={c.name} className="flex items-center justify-between text-sm">
                  <span className="truncate">
                    {c.name} <span className="text-muted-foreground">· {c.botId}</span>
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void remove(c.name)}
                    data-testid={`facet-channel-del-${c.name}`}
                  >
                    {t("facetMine.channels.delete")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <Label>{t("facetMine.channels.name")}</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("facetMine.channels.namePlaceholder")}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label>{t("facetMine.channels.bot")}</Label>
              <select
                className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                value={botId}
                onChange={(e) => setBotId(e.target.value)}
                aria-label={t("facetMine.channels.bot")}
              >
                <option value="">{t("facetMine.channels.botPlaceholder")}</option>
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <Label>{t("facetMine.channels.chatKey")}</Label>
              <Input
                value={chatKey}
                onChange={(e) => setChatKey(e.target.value)}
                placeholder={t("facetMine.channels.chatKeyPlaceholder")}
              />
            </div>
            <Button
              size="sm"
              onClick={() => void add()}
              disabled={busy || !name.trim() || !botId || !chatKey.trim()}
              data-testid="facet-channel-bind"
            >
              {t("facetMine.channels.bind")}
            </Button>
          </div>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">{t("facetMine.channels.loading")}</p>
      )}
    </section>
  );
}
