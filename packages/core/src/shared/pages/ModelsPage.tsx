// ModelsPage — first-class /models surface for LLM provider management.
//
// Lists configured providers (env Volces + user-added), supports Add / Edit /
// Delete with a confirmation dialog, tests live connections, and sets the
// default model. Provider writes hot-reload dsh (settings.yaml +
// .credentials.yaml are Chokidar-watched), so a successful save shows a
// "settings updated" toast and refetches; the WS `models` event refreshes the
// sidebar model chip. API keys never reach the client (hasKey only).

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "../components/ui/dialog";
import { PageShell } from "../components/ui/page-shell";
import { EmptyState, ErrorState, SkeletonList } from "../components/ui/states-kit";
import { ProviderCard } from "../components/llm/ProviderCard";
import { ProviderForm, type ProviderFormValue } from "../components/llm/ProviderForm";
import { VoiceCard } from "../components/llm/VoiceCard";
import { showToast } from "../components/ui/toast";
import { useAuthStore } from "../hooks/useAuth";
import {
  listProviders,
  createProvider,
  updateProvider,
  deleteProvider,
  getDefault,
  type LlmProvider,
} from "@platform/core";

type FormState =
  | { mode: "closed" }
  | { mode: "add" }
  | { mode: "edit"; provider: LlmProvider };

export function ModelsPage() {
  const { t } = useTranslation();
  // Admin-only actions (sync, model-list editing) mirror the server gate:
  // hidden for non-admins when auth is on, shown to everyone when auth is off
  // (the machine owner — the same semantics as ctx.requireAdmin).
  const auth = useAuthStore();
  const authOn = auth.mode !== null && auth.mode !== "none";
  const adminGroups = auth.adminGroups ?? ["admin"];
  const isAdmin = !authOn || Boolean(auth.groups?.some?.((g) => adminGroups.includes(g)));
  // Personal providers (add-user-supplied-credentials, L1): any signed-in
  // identity may manage its OWN model services; the server scopes them to that
  // identity. A platform-default provider still needs admin.
  const signedIn = Boolean(auth.email) || !authOn;
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>({ mode: "closed" });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<LlmProvider | null>(null);
  const [defaultModelId, setDefaultModelId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, def] = await Promise.all([listProviders(), getDefault()]);
      setProviders(list);
      setDefaultModelId(def.modelId);
    } catch (e) {
      // A failed read is NOT "no providers configured": keep it as an error so
      // the page never renders the empty conclusion for a 500/403.
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const openAdd = () => {
    setFormError(null);
    setForm({ mode: "add" });
  };

  const openEdit = (p: LlmProvider) => {
    setFormError(null);
    setForm({ mode: "edit", provider: p });
  };

  const closeForm = () => {
    if (!saving) setForm({ mode: "closed" });
  };

  const submitForm = async (value: ProviderFormValue) => {
    setSaving(true);
    setFormError(null);
    try {
      if (form.mode === "add") {
        await createProvider(value);
      } else if (form.mode === "edit") {
        // Omit apiKey when blank → "keep current" on the server.
        const payload: ProviderFormValue = { ...value };
        if (!payload.apiKey) delete (payload as { apiKey?: string }).apiKey;
        await updateProvider(form.provider.id, payload);
      }
      setForm({ mode: "closed" });
      showToast({ severity: "success", title: t("modelsPage.settingsUpdated") });
      await refresh();
    } catch (e) {
      const msg = (e as Error).message;
      setFormError(msg);
      if ((e as { status?: number }).status === 409 && msg.includes("another edit")) {
        showToast({ severity: "error", title: t("modelsPage.anotherEditInProgress") });
      }
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await deleteProvider(toDelete.id);
      setToDelete(null);
      showToast({ severity: "success", title: t("modelsPage.settingsUpdated") });
      await refresh();
    } catch (e) {
      showToast({ severity: "error", title: (e as Error).message });
    }
  };

  const currentDefaultName = (() => {
    for (const p of providers) {
      const m = p.models.find((id) => id === defaultModelId);
      if (m) return `${p.name} · ${m}`;
    }
    return defaultModelId;
  })();

  const addAction = (isAdmin || signedIn) ? (
    <Button onClick={openAdd} data-testid="llm-add-provider">
      <Plus className="mr-1 h-4 w-4" />
      {t("modelsPage.addProvider")}
    </Button>
  ) : undefined;

  return (
    <>
      <PageShell
        embedded
        title={t("modelsPage.title")}
        subtitle={
          currentDefaultName ? (
            <>
              {t("modelsPage.defaultLabel")}:{" "}
              <span className="font-medium text-foreground">{currentDefaultName}</span>
            </>
          ) : undefined
        }
        actions={addAction}
        data-testid="models-page"
      >
        <div className="flex w-full flex-col gap-6 pb-6 pt-4">
          {loading && providers.length === 0 ? (
            <SkeletonList rows={4} />
          ) : error ? (
            <ErrorState
              message={t("modelsPage.loadFailed", { error })}
              onRetry={refresh}
              retryLabel={t("common.retry")}
              data-testid="models-error"            />
          ) : providers.length === 0 ? (
            <EmptyState title={t("modelsPage.empty")} action={addAction} />
          ) : (
            <div className="flex flex-col gap-4">
              {providers.map((p) => (
                <ProviderCard
                  key={p.id}
                  provider={p}
                  isAdmin={isAdmin}
                  onEdit={openEdit}
                  onDelete={setToDelete}
                  onModelsChanged={refresh}
                />
              ))}
            </div>
          )}

          {/* Voice lane settings (voice-lane): the deployment's ASR/TTS block,
              after the providers — the same "models" surface, the admin gate
              mirrors the provider actions above. */}
          <VoiceCard isAdmin={isAdmin} />
        </div>
      </PageShell>

      <ProviderForm
        open={form.mode !== "closed"}
        provider={form.mode === "edit" ? form.provider : null}
        saving={saving}
        error={formError}
        onClose={closeForm}
        onSubmit={submitForm}
      />

      {/* Delete confirmation */}
      <Dialog open={Boolean(toDelete)} onOpenChange={(o) => !o && setToDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("modelsPage.confirmDeleteTitle")}</DialogTitle>
            <DialogDescription>
              {t("modelsPage.confirmDelete", { name: toDelete?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setToDelete(null)}>
              {t("modelsPage.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={confirmDelete}
              data-testid="llm-delete-confirm"
            >
              {t("modelsPage.deleteProvider")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
