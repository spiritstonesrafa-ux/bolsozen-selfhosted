import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { Bell, Download, LogOut, Mail, Moon, Sun } from "lucide-react";
import {
  getNotificationFeatureState,
  getReadyPushSubscription,
  serializePushSubscription,
  subscribeCurrentDevice,
  unsubscribeCurrentDevice,
} from "@/lib/notification-push.browser";
import {
  getCurrentDeviceSubscriptionStatus,
  getNotificationPreferences,
  getVapidPublicKey,
  registerPushSubscription,
  removePushSubscription,
  sendTestNotificationToCurrentDevice,
  upsertNotificationPreferences,
} from "@/lib/notification.functions";
import { toast } from "sonner";
import { RestoreBackup } from "@/components/restore-backup";
import { NotificationSoundSetting } from "@/components/notification-sound";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { exportBackup, getProfile, updateProfile } from "@/lib/finance.functions";
import { supabase } from "@/integrations/supabase/client";
import { getBrowserNotificationTimeZone } from "@/lib/notification-validation";
import { queryKeys } from "@/lib/query-keys";

export const Route = createFileRoute("/_authenticated/perfil")({
  head: () => ({
    meta: [
      { title: "Seu perfil — BolsoZen" },
      { name: "description", content: "Ajuste seu nome, o tema do app e exporte seus dados." },
      { property: "og:title", content: "Seu perfil — BolsoZen" },
      { property: "og:description", content: "Preferências e dados da sua conta BolsoZen." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Profile,
});

function Profile() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [pushState, setPushState] =
    useState<ReturnType<typeof getNotificationFeatureState>>("default");
  const [pushSubscription, setPushSubscription] = useState<PushSubscription | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState("");
  const [reminderEnabled, setReminderEnabled] = useState(false);
  const [reminderTime, setReminderTime] = useState("20:00");
  const [reminderTimezone, setReminderTimezone] = useState<string | null>(null);
  const [reminderHasSubscription, setReminderHasSubscription] = useState(false);
  const [reminderLoading, setReminderLoading] = useState(true);
  const [reminderBusy, setReminderBusy] = useState(false);
  const [reminderMessage, setReminderMessage] = useState("");
  const [exporting, setExporting] = useState(false);
  const { user } = Route.useRouteContext();
  const accountInfo = user?.email
    ? {
        email: user.email,
        providerLabel: user.app_metadata?.["provider"] === "google" ? "Google" : "E-mail e senha",
      }
    : null;

  const fetchProfile = useServerFn(getProfile);
  const saveProfile = useServerFn(updateProfile);
  const downloadBackup = useServerFn(exportBackup);
  const getVapidKey = useServerFn(getVapidPublicKey);
  const savePushSubscription = useServerFn(registerPushSubscription);
  const getSubscriptionStatus = useServerFn(getCurrentDeviceSubscriptionStatus);
  const deletePushSubscription = useServerFn(removePushSubscription);
  const sendTestPush = useServerFn(sendTestNotificationToCurrentDevice);
  const fetchReminderPreferences = useServerFn(getNotificationPreferences);
  const saveReminderPreferences = useServerFn(upsertNotificationPreferences);

  const { data } = useQuery({ queryKey: queryKeys.profile, queryFn: () => fetchProfile() });

  useEffect(() => {
    if (data?.display_name) setName(data.display_name);
  }, [data?.display_name]);

  const save = useMutation({
    mutationFn: (patch: { display_name?: string; theme?: "light" | "dark" }) =>
      saveProfile({ data: patch }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.profile });
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboardAnalytics });
      toast.success("Tudo certo!");
    },
    onError: () => toast.error("Não consegui salvar agora."),
  });

  const isDark = data?.theme === "dark";

  useEffect(() => {
    let cancelled = false;
    void fetchReminderPreferences()
      .then((preferences) => {
        if (cancelled) return;
        const browserTimezone = getBrowserNotificationTimeZone();
        setReminderEnabled(preferences.dailyReminderEnabled);
        setReminderTime(preferences.dailyReminderTime ?? "20:00");
        setReminderTimezone(
          preferences.timezone ?? (preferences.hasStoredPreference ? null : browserTimezone),
        );
        setReminderHasSubscription(preferences.hasPushSubscription);
      })
      .catch(() => {
        if (!cancelled) setReminderMessage("Não foi possível carregar o lembrete agora.");
      })
      .finally(() => {
        if (!cancelled) setReminderLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchReminderPreferences]);

  async function saveReminder() {
    if (!reminderTimezone && reminderEnabled) {
      setReminderMessage("Não foi possível validar o fuso deste dispositivo.");
      return;
    }
    setReminderBusy(true);
    setReminderMessage("");
    try {
      const saved = await saveReminderPreferences({
        data: {
          dailyReminderEnabled: reminderEnabled,
          dailyReminderTime: reminderTime,
          timezone: reminderTimezone,
        },
      });
      setReminderTime(saved.dailyReminderTime ?? reminderTime);
      setReminderTimezone(saved.timezone ?? reminderTimezone);
      setReminderHasSubscription(saved.hasPushSubscription);
      toast.success("Preferências do lembrete salvas.");
      if (reminderEnabled && !saved.hasPushSubscription) {
        setReminderMessage(
          "Lembrete configurado. Ative as notificações em pelo menos um dispositivo para recebê-lo.",
        );
      } else {
        setReminderMessage("Lembrete diário configurado.");
      }
    } catch {
      setReminderMessage("Não foi possível salvar o lembrete. Tente novamente.");
    } finally {
      setReminderBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void getReadyPushSubscription()
      .then(async (subscription) => {
        if (cancelled) return;
        setPushSubscription(subscription);
        if (!subscription) {
          setPushState(getNotificationFeatureState());
          return;
        }
        const serialized = serializePushSubscription(subscription);
        const status = await getSubscriptionStatus({ data: { endpoint: serialized.endpoint } });
        if (!cancelled)
          setPushState(status.subscribed ? "granted-subscribed" : "granted-not-subscribed");
      })
      .catch(() => {
        if (!cancelled) setPushState(getNotificationFeatureState());
      });
    return () => {
      cancelled = true;
    };
  }, [getSubscriptionStatus]);

  async function activatePush() {
    setPushMessage("");
    const featureState = getNotificationFeatureState();
    if (featureState === "unsupported")
      return setPushMessage("Notificações não estão disponíveis neste navegador.");
    if (featureState === "insecure")
      return setPushMessage("Notificações exigem uma conexão segura neste navegador.");
    if (featureState === "denied")
      return setPushMessage(
        "As notificações estão bloqueadas neste navegador. Altere a permissão nas configurações do navegador para ativá-las.",
      );
    setPushBusy(true);
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "default") {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          setPushState(permission === "denied" ? "denied" : "default");
          setPushMessage(
            permission === "denied"
              ? "As notificações estão bloqueadas neste navegador. Altere a permissão nas configurações do navegador para ativá-las."
              : "A permissão não foi concedida.",
          );
          return;
        }
      }
      const config = await getVapidKey();
      if (!config.configured) {
        setPushMessage("Notificações Push ainda não estão configuradas neste ambiente.");
        return;
      }
      const subscription = await subscribeCurrentDevice(config.publicKey);
      const serialized = serializePushSubscription(subscription);
      await savePushSubscription({ data: serialized });
      setPushSubscription(subscription);
      setPushState("granted-subscribed");
      setPushMessage("Notificações ativas neste dispositivo.");
    } catch {
      setPushMessage("Não foi possível ativar as notificações agora.");
    } finally {
      setPushBusy(false);
    }
  }

  async function sendPushTest() {
    setPushBusy(true);
    setPushMessage("");
    try {
      const subscription = pushSubscription ?? (await getReadyPushSubscription());
      if (!subscription) return setPushMessage("Ative as notificações neste dispositivo primeiro.");
      const serialized = serializePushSubscription(subscription);
      const result = await sendTestPush({ data: { endpoint: serialized.endpoint } });
      setPushMessage(result.message);
    } catch {
      setPushMessage("Não foi possível enviar a notificação agora.");
    } finally {
      setPushBusy(false);
    }
  }

  async function disablePush() {
    setPushBusy(true);
    setPushMessage("");
    try {
      const subscription = pushSubscription ?? (await getReadyPushSubscription());
      if (subscription) {
        const serialized = serializePushSubscription(subscription);
        await deletePushSubscription({ data: { endpoint: serialized.endpoint } });
        await unsubscribeCurrentDevice(subscription);
      }
      setPushSubscription(null);
      setPushState("granted-not-subscribed");
      setPushMessage("Notificações desativadas neste dispositivo.");
    } catch {
      setPushMessage("Não foi possível desativar completamente este dispositivo. Tente novamente.");
    } finally {
      setPushBusy(false);
    }
  }

  function toggleTheme() {
    const currentlyDark = document.documentElement.classList.contains("dark");
    const prev = currentlyDark ? "dark" : "light";
    const next = currentlyDark ? "light" : "dark";
    const apply = (mode: "light" | "dark") => {
      document.documentElement.classList.toggle("dark", mode === "dark");
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute("content", mode === "dark" ? "#1a2630" : "#2b5a6b");
      try {
        localStorage.setItem("bolsozen-theme", mode);
      } catch {
        /* ignore restricted storage */
      }
    };
    apply(next);
    save.mutate(
      { theme: next },
      {
        onError: () => apply(prev),
      },
    );
  }

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    try {
      const backup = await downloadBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "bolsozen-backup.json";
      link.click();
      URL.revokeObjectURL(url);
      toast.success("Backup exportado com sucesso.");
    } catch {
      toast.error("Não foi possível exportar seus dados agora.");
    } finally {
      setExporting(false);
    }
  }

  async function handleSignOut() {
    try {
      const subscription = pushSubscription ?? (await getReadyPushSubscription());
      if (subscription) {
        const serialized = serializePushSubscription(subscription);
        await deletePushSubscription({ data: { endpoint: serialized.endpoint } });
        await unsubscribeCurrentDevice(subscription);
      }
    } catch {
      /* best-effort cleanup before sign-out */
    }
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }

  return (
    <AppShell title="Perfil" subtitle="Do seu jeito, no seu ritmo">
      <section aria-labelledby="profile-name" className="zen-card p-5 md:p-6">
        <h2 id="profile-name" className="mb-4 text-base font-semibold">
          Preferências pessoais
        </h2>
        <label className="block space-y-1.5">
          <span className="text-sm font-semibold">Como o Zen deve te chamar</span>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-12 rounded-2xl px-4 shadow-none"
          />
        </label>
        <Button
          type="button"
          onClick={() => save.mutate({ display_name: name.trim() })}
          disabled={!name.trim() || save.isPending}
          className="mt-3 h-11 w-full rounded-full surface-calm text-sm font-bold text-primary-foreground shadow-zen transition-transform active:scale-[0.99] motion-reduce:transform-none"
        >
          Salvar nome
        </Button>
      </section>

      <section aria-labelledby="profile-daily-reminder" className="mt-6">
        <h2 id="profile-daily-reminder" className="mb-3 px-1 text-base font-semibold">
          Lembrete di&#225;rio
        </h2>
        <div className="zen-card space-y-4 p-5 md:p-6">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold">Lembrete di&#225;rio</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Escolha o hor&#225;rio para lembrar de registrar seus lan&#231;amentos.
              </p>
            </div>
            <Switch
              checked={reminderEnabled}
              onCheckedChange={setReminderEnabled}
              disabled={reminderLoading || reminderBusy}
              aria-label="Ativar lembrete diario"
            />
          </div>
          <label className="block space-y-1.5">
            <span className="text-sm font-semibold">Hor&#225;rio</span>
            <Input
              type="time"
              value={reminderTime}
              onChange={(event) => setReminderTime(event.target.value)}
              disabled={reminderLoading || reminderBusy}
              className="h-12 rounded-2xl px-4 shadow-none"
            />
          </label>
          <div>
            <p className="text-sm font-semibold">Fuso hor&#225;rio</p>
            <p className="mt-1 break-all text-sm text-muted-foreground">
              {reminderTimezone ?? "Fuso deste dispositivo indisponível"}
            </p>
          </div>
          {reminderMessage ? (
            <p className="text-sm text-muted-foreground">{reminderMessage}</p>
          ) : null}
          <Button
            type="button"
            onClick={saveReminder}
            disabled={reminderLoading || reminderBusy}
            className="h-11 w-full rounded-full surface-calm text-sm font-bold text-primary-foreground"
          >
            {reminderBusy ? "Salvando..." : "Salvar lembrete"}
          </Button>
          {reminderEnabled && reminderHasSubscription ? (
            <p className="text-xs text-muted-foreground">
              Lembrete di&#225;rio ativo para {reminderTime}.
            </p>
          ) : null}
        </div>
      </section>

      <section aria-labelledby="profile-notifications" className="mt-6">
        <h2 id="profile-notifications" className="mb-3 px-1 text-base font-semibold">
          Notificações neste dispositivo
        </h2>
        <div className="zen-card p-5 md:p-6">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
              <Bell className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">
                {pushState === "granted-subscribed"
                  ? "Notificações ativas neste dispositivo"
                  : "Receba avisos do BolsoZen neste dispositivo"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {pushState === "unsupported"
                  ? "Notificações não estão disponíveis neste navegador."
                  : pushState === "insecure"
                    ? "Notificações exigem uma conexão segura."
                    : pushState === "denied"
                      ? "As notificações estão bloqueadas neste navegador."
                      : "Você escolhe quando ativar e pode desativar a qualquer momento."}
              </p>
            </div>
          </div>
          {pushMessage ? <p className="mt-3 text-sm text-muted-foreground">{pushMessage}</p> : null}
          {pushState === "granted-subscribed" ? (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Button
                type="button"
                onClick={sendPushTest}
                disabled={pushBusy}
                className="h-11 rounded-full surface-calm text-sm font-bold text-primary-foreground"
              >
                Enviar notificação de teste
              </Button>
              <Button
                type="button"
                onClick={disablePush}
                disabled={pushBusy}
                variant="outline"
                className="h-11 rounded-full text-sm font-bold"
              >
                Desativar neste dispositivo
              </Button>
            </div>
          ) : pushState === "unsupported" ||
            pushState === "insecure" ||
            pushState === "denied" ? null : (
            <Button
              type="button"
              onClick={activatePush}
              disabled={pushBusy}
              className="mt-4 h-11 w-full rounded-full surface-calm text-sm font-bold text-primary-foreground"
            >
              Ativar neste dispositivo
            </Button>
          )}
          <NotificationSoundSetting />
        </div>
      </section>

      <section aria-labelledby="profile-account" className="mt-6">
        <h2 id="profile-account" className="mb-3 px-1 text-base font-semibold">
          Conta e aplicativo
        </h2>
        <div className="zen-card divide-y divide-border overflow-hidden">
          {accountInfo ? (
            <div className="flex items-center gap-3 p-4">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
                <Mail className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{accountInfo.email}</p>
                <p className="text-xs text-muted-foreground">
                  Conectado via {accountInfo.providerLabel}
                </p>
              </div>
            </div>
          ) : null}
          <Button
            type="button"
            onClick={toggleTheme}
            variant="ghost"
            className="flex h-auto min-h-16 w-full items-center justify-start gap-3 rounded-none p-4 text-left transition-colors hover:bg-muted/40"
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
              {isDark ? <Moon className="h-5 w-5" /> : <Sun className="h-5 w-5" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">
                Tema {isDark ? "escuro" : "claro"}
              </span>
              <span className="block text-xs text-muted-foreground">Toque para alternar</span>
            </span>
          </Button>
          <Button
            type="button"
            onClick={handleExport}
            disabled={exporting}
            variant="ghost"
            className="flex h-auto min-h-16 w-full items-center justify-start gap-3 rounded-none p-4 text-left transition-colors hover:bg-muted/40"
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
              <Download className="h-5 w-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">
                {exporting ? "Exportando seus dados..." : "Exportar meus dados"}
              </span>
              <span className="block text-xs text-muted-foreground">Baixe um backup em JSON</span>
            </span>
          </Button>
          <RestoreBackup />
          <Button
            type="button"
            onClick={handleSignOut}
            variant="ghost"
            className="flex h-auto min-h-16 w-full items-center justify-start gap-3 rounded-none p-4 text-left transition-colors hover:bg-muted/40"
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-muted text-destructive">
              <LogOut className="h-5 w-5" />
            </span>
            <span className="min-w-0 flex-1 text-sm font-semibold text-destructive">
              Sair da conta
            </span>
          </Button>
        </div>
      </section>
    </AppShell>
  );
}
