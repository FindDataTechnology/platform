// ── 凭据（credential ability 的用户可见面 · us-credentials-web-face）───────
//
// 人在这里做两件事：看这台机器上有哪些凭据、覆盖哪台机、什么时候换的；
// 要看明文时自己确认并写用途。设计取舍：
//   · 明文不在列表里出现：只有点了「看明文」、填了用途、再确认一次，
//     才向后端要一次，且拿到的值只在这一行上停留到手动收起。
//   · 这页不是 CLI 的替代：agent 从这里永远读不到明文（后端按本机 owner 认人），
//     所以页面明确写着「agent 请走 facet cred get …」，不让人以为这里能替 agent 拿钥匙。
//   · 没装运行时给安装指引，不假装"没有凭据"。

import { useCallback, useEffect, useState } from "react";
import { lt } from "./local-i18n";

type Scope = { hosts?: string[]; projects?: string[]; spaces?: string[] };
type Entry = {
  id: string;
  kind: string;
  label?: string | null;
  owner?: string | null;
  scope?: Scope;
  scopeText?: string | null;
  rotatedAt?: string | null;
  meta?: Record<string, unknown>;
};
type ListBody = {
  ok: boolean;
  available?: boolean;
  error?: { code?: string; message?: string; hint?: string } | string;
  entries?: Entry[];
  principal?: string | null;
  policySource?: string | null;
};

async function jfetch(url: string, init?: RequestInit) {
  const r = await fetch(url, { headers: { "content-type": "application/json" }, ...init });
  const body = await r.json().catch(() => null);
  return { status: r.status, body };
}

const errorOf = (body: unknown): { code: string; message: string; hint?: string } | null => {
  if (!body || typeof body !== "object") return null;
  const err = (body as { error?: unknown }).error;
  if (!err) return null;
  if (typeof err === "string") return { code: "", message: err };
  const e = err as { code?: string; message?: string; hint?: string };
  return { code: e.code ?? "", message: e.message ?? "", hint: e.hint };
};

export function CredentialsView() {
  const [list, setList] = useState<ListBody | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<{ id: string; value: string; kind: string } | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { status, body } = await jfetch("/api/credentials");
    const err = errorOf(body);
    if (status === 401) {
      setProblem(lt("未登录：这页只对已登录的本机 owner 开放。"));
      setList(null);
    } else if (err) {
      setProblem(err.message || lt("读取失败"));
      setList(null);
    } else {
      setList(body as ListBody);
      setProblem(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const reveal = useCallback(
    async (id: string) => {
      setBusy(true);
      setRevealError(null);
      const { status, body } = await jfetch(`/api/credentials/${encodeURIComponent(id)}/reveal`, {
        method: "POST",
        body: JSON.stringify({ confirm: true, reason }),
      });
      setBusy(false);
      const err = errorOf(body);
      if (status === 200 && body && (body as { ok?: boolean }).ok) {
        const got = body as { id: string; secret: string; kind: string };
        setSecret({ id: got.id, value: got.secret, kind: got.kind });
        setOpenId(null);
        setReason("");
        return;
      }
      if (err?.code === "CRED_WEB_OWNER_ONLY") {
        setRevealError(lt("这一步只对本机人类 owner 开放；agent 请用 facet cred get <id> --reveal。"));
      } else if (err?.code === "CRED_REVEAL_NEEDS_APPROVAL") {
        setRevealError(lt("要先确认，并写清用途（至少 4 个字）。"));
      } else {
        setRevealError(err?.message || `${status}`);
      }
    },
    [reason],
  );

  const entries = list?.entries ?? [];
  const installHint = errorOf(list)?.code === "CRED_RUNTIME_MISSING" || list?.available === false;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="text-2xl font-semibold">{lt("凭据")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {lt("这台机器上登记过的凭据：清单只给元数据（覆盖哪台机、什么时候换的），明文点开要你本人确认并写用途，一次一条、留审计。")}
      </p>
      {list?.principal && (
        <p className="mt-1 text-xs text-muted-foreground">
          {lt("当前身份")}：<code className="rounded bg-muted px-1">{list.principal}</code>
          {list.policySource ? ` · ${lt("策略")}: ${list.policySource}` : ""}
        </p>
      )}

      {loading && <p className="mt-6 text-sm text-muted-foreground">{lt("读取中…")}</p>}
      {problem && <p className="mt-6 text-sm text-destructive">{problem}</p>}

      {!loading && installHint && (
        <div className="mt-6 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm">
          <p className="font-medium">{lt("这台机器还没装凭据运行时")}</p>
          <p className="mt-1 text-muted-foreground">
            {lt("装上之后这里才有清单；不给安装指引、让你自己去翻 ~/.ssh 才是错的做法。")}
          </p>
          <pre className="mt-2 overflow-x-auto rounded bg-black/80 p-3 text-xs text-white">
            bash scripts/install-cred-runtime.sh
          </pre>
        </div>
      )}

      {!loading && !problem && !installHint && entries.length === 0 && (
        <p className="mt-6 text-sm text-muted-foreground">{lt("这台机器还没有登记任何凭据。")}</p>
      )}

      {entries.length > 0 && (
        <table className="mt-6 w-full table-fixed border-collapse text-sm">
          <thead>
            <tr className="text-left text-xs uppercase text-muted-foreground">
              <th className="w-[30%] py-2">{lt("凭据")}</th>
              <th className="w-[12%] py-2">{lt("类型")}</th>
              <th className="w-[32%] py-2">{lt("覆盖")}</th>
              <th className="w-[14%] py-2">{lt("上次更换")}</th>
              <th className="w-[12%] py-2" />
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => {
              const isOpen = openId === e.id;
              const shown = secret?.id === e.id ? secret : null;
              return (
                <tr key={e.id} className="border-t align-top">
                  <td className="py-3 pr-3">
                    <div className="font-medium">{e.label || e.id}</div>
                    <div className="mt-0.5 break-all text-xs text-muted-foreground">{e.id}</div>
                  </td>
                  <td className="py-3 pr-3 text-xs">{e.kind}</td>
                  <td className="py-3 pr-3 text-xs text-muted-foreground">{e.scopeText || "—"}</td>
                  <td className="py-3 pr-3 text-xs text-muted-foreground">
                    {e.rotatedAt ? e.rotatedAt.slice(0, 19).replace("T", " ") : "—"}
                  </td>
                  <td className="py-3 text-right">
                    {shown ? (
                      <button
                        type="button"
                        className="text-xs underline"
                        onClick={() => setSecret(null)}
                        data-testid={`cred-hide-${e.id}`}
                      >
                        {lt("收起明文")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="text-xs underline"
                        onClick={() => {
                          setOpenId(isOpen ? null : e.id);
                          setRevealError(null);
                        }}
                        data-testid={`cred-reveal-${e.id}`}
                      >
                        {lt("看明文")}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {entries.length > 0 && (
        <div className="mt-4">
          {entries
            .filter((e) => e.id === openId)
            .map((e) => (
              <div key={e.id} className="rounded-md border p-4 text-sm" data-testid="cred-approval">
                <p className="font-medium">{lt("确认读取明文")}：<code>{e.id}</code></p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {lt("读完这一段就收起：明文只在这个页面停留，后端每条都留审计（谁、什么用途、哪个会话）。")}
                </p>
                <input
                  className="mt-3 w-full rounded border px-2 py-1 text-sm"
                  placeholder={lt("用途（至少 4 个字，会进审计）")}
                  value={reason}
                  onChange={(ev) => setReason(ev.target.value)}
                  data-testid="cred-reason"
                />
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    className="rounded bg-primary px-3 py-1 text-sm text-primary-foreground disabled:opacity-50"
                    disabled={busy || reason.trim().length < 4}
                    onClick={() => void reveal(e.id)}
                    data-testid="cred-confirm"
                  >
                    {busy ? lt("读取中…") : lt("确认并读明文")}
                  </button>
                  <button
                    type="button"
                    className="rounded border px-3 py-1 text-sm"
                    onClick={() => {
                      setOpenId(null);
                      setRevealError(null);
                    }}
                  >
                    {lt("取消")}
                  </button>
                </div>
                {revealError && <p className="mt-2 text-xs text-destructive">{revealError}</p>}
              </div>
            ))}
        </div>
      )}

      {secret && (
        <div className="mt-4 rounded-md border border-emerald-300 bg-emerald-50 p-4 text-sm" data-testid="cred-secret">
          <div className="flex items-center justify-between">
            <p className="font-medium">{lt("明文（离开这一页就没了）")}：<code>{secret.id}</code></p>
            <button
              type="button"
              className="text-xs underline"
              onClick={() => void navigator.clipboard?.writeText(secret.value)}
            >
              {lt("复制")}
            </button>
          </div>
          <pre className="mt-2 max-h-40 overflow-auto break-all rounded bg-black/80 p-3 text-xs text-white">
            {secret.value}
          </pre>
          <p className="mt-2 text-xs text-muted-foreground">
            {lt("用完请收起；这条读取已经写进 audit.log。")}
          </p>
        </div>
      )}
    </div>
  );
}
