import { createServerFn } from "@tanstack/react-start";
import { ChatRateLimiter } from "@/lib/chat-hardening.server";
import {
  createTestNotificationPayload,
  getVapidPublicConfig,
  sendNotification,
} from "@/lib/notification-push.server";

const pushTestRateLimiter = new ChatRateLimiter(5, 60_000);
const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  defaultNotificationPreferences,
  notificationPreferencesSchema,
  normalizeNotificationTime,
  pushSubscriptionSchema,
} from "@/lib/notification-validation";

type PreferenceRow = {
  daily_reminder_enabled: boolean;
  daily_reminder_time: string | null;
  timezone: string | null;
};

type SubscriptionRow = { id: string; endpoint?: string; p256dh?: string; auth?: string };

type DeleteQuery = {
  eq(column: string, value: string): DeleteQuery;
  then<TResult1 = { error: Error | null }, TResult2 = never>(
    onfulfilled?: ((value: { error: Error | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2>;
};

type SelectQuery<Row> = {
  eq(column: string, value: string): SelectQuery<Row>;
  limit(count: number): SelectQuery<Row>;
  maybeSingle(): Promise<{ data: Row | null; error: Error | null }>;
};

type NotificationClient = {
  from(table: "notification_preferences"): {
    select(columns: string): SelectQuery<PreferenceRow>;
    upsert(
      values: Record<string, unknown>,
      options: { onConflict: string },
    ): {
      select(columns: string): {
        single(): Promise<{ data: PreferenceRow | null; error: Error | null }>;
      };
    };
    delete(): DeleteQuery;
  };
  from(table: "push_subscriptions"): {
    upsert(
      values: Record<string, unknown>,
      options: { onConflict: string },
    ): {
      select(columns: string): {
        single(): Promise<{ data: SubscriptionRow | null; error: Error | null }>;
      };
    };
    delete(): DeleteQuery;
    select(columns: string): SelectQuery<SubscriptionRow>;
  };
};
function notifications(supabase: unknown): NotificationClient {
  return supabase as NotificationClient;
}

function toPreferences(row: PreferenceRow | null, hasPushSubscription = false) {
  if (!row) {
    return { ...defaultNotificationPreferences(), hasPushSubscription, hasStoredPreference: false };
  }
  return {
    dailyReminderEnabled: row.daily_reminder_enabled,
    dailyReminderTime: normalizeNotificationTime(row.daily_reminder_time),
    timezone: row.timezone,
    hasPushSubscription,
    hasStoredPreference: true,
  };
}

async function hasPushSubscriptionForUser(supabase: unknown, userId: string) {
  const { data, error } = await notifications(supabase)
    .from("push_subscriptions")
    .select("id")
    .eq("user_id", userId)
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export const getNotificationPreferences = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await notifications(context.supabase)
      .from("notification_preferences")
      .select("daily_reminder_enabled, daily_reminder_time, timezone")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (error) throw error;
    const hasPushSubscription = await hasPushSubscriptionForUser(context.supabase, context.userId);
    return toPreferences(data, hasPushSubscription);
  });

export const upsertNotificationPreferences = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => notificationPreferencesSchema.parse(input))
  .handler(async ({ context, data }) => {
    const validated = notificationPreferencesSchema.parse(data);
    const { data: row, error } = await notifications(context.supabase)
      .from("notification_preferences")
      .upsert(
        {
          user_id: context.userId,
          daily_reminder_enabled: validated.dailyReminderEnabled,
          daily_reminder_time: normalizeNotificationTime(validated.dailyReminderTime) ?? "20:00",
          timezone: validated.timezone,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" },
      )
      .select("daily_reminder_enabled, daily_reminder_time, timezone")
      .single();
    if (error) throw error;
    const hasPushSubscription = await hasPushSubscriptionForUser(context.supabase, context.userId);
    return toPreferences(row, hasPushSubscription);
  });

export const disableDailyReminder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { error } = await notifications(context.supabase)
      .from("notification_preferences")
      .delete()
      .eq("user_id", context.userId);
    if (error) throw error;
    return defaultNotificationPreferences();
  });

export const registerPushSubscription = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => pushSubscriptionSchema.parse(input))
  .handler(async ({ context, data }) => {
    const validated = pushSubscriptionSchema.parse(data);
    const { data: existingRows, error: countError } = await (
      context.supabase as unknown as {
        from(table: "push_subscriptions"): {
          select(columns: string): {
            eq(
              column: string,
              value: string,
            ): {
              neq(
                column: string,
                value: string,
              ): Promise<{ data: Array<{ id: string }> | null; error: Error | null }>;
            };
          };
        };
      }
    )
      .from("push_subscriptions")
      .select("id")
      .eq("user_id", context.userId)
      .neq("endpoint", validated.endpoint);
    if (countError) throw countError;
    if ((existingRows?.length ?? 0) >= MAX_PUSH_SUBSCRIPTIONS_PER_USER) {
      throw new Error("Limite de dispositivos com notificações atingido.");
    }
    const { error } = await notifications(context.supabase)
      .from("push_subscriptions")
      .upsert(
        {
          user_id: context.userId,
          endpoint: validated.endpoint,
          p256dh: validated.keys.p256dh,
          auth: validated.keys.auth,
          user_agent: validated.userAgent ?? null,
          last_seen_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "endpoint" },
      )
      .select("id")
      .single();
    if (error) throw error;
    return { registered: true };
  });

export const removePushSubscription = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => pushSubscriptionSchema.pick({ endpoint: true }).parse(input))
  .handler(async ({ context, data }) => {
    const validated = pushSubscriptionSchema.pick({ endpoint: true }).parse(data);
    const { error } = await notifications(context.supabase)
      .from("push_subscriptions")
      .delete()
      .eq("user_id", context.userId)
      .eq("endpoint", validated.endpoint);
    if (error) throw error;
    return { removed: true };
  });

export const getCurrentDeviceSubscriptionStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => pushSubscriptionSchema.pick({ endpoint: true }).parse(input))
  .handler(async ({ context, data }) => {
    const validated = pushSubscriptionSchema.pick({ endpoint: true }).parse(data);
    const { data: row, error } = await notifications(context.supabase)
      .from("push_subscriptions")
      .select("id")
      .eq("user_id", context.userId)
      .eq("endpoint", validated.endpoint)
      .maybeSingle();
    if (error) throw error;
    return { subscribed: Boolean(row) };
  });

export const getVapidPublicKey = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(() => getVapidPublicConfig());

export const sendTestNotificationToCurrentDevice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => pushSubscriptionSchema.pick({ endpoint: true }).parse(input))
  .handler(async ({ context, data }) => {
    const rate = pushTestRateLimiter.check(context.userId);
    if (!rate.allowed) {
      return {
        sent: false as const,
        kind: "transient" as const,
        message: "Muitos testes em sequência. Aguarde um minuto.",
      };
    }
    const validated = pushSubscriptionSchema.pick({ endpoint: true }).parse(data);
    const { data: row, error } = await notifications(context.supabase)
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth")
      .eq("user_id", context.userId)
      .eq("endpoint", validated.endpoint)
      .maybeSingle();

    if (error) throw error;
    if (!row?.endpoint || !row.p256dh || !row.auth) {
      return {
        sent: false as const,
        kind: "not-registered" as const,
        message: "Este dispositivo ainda não está ativo.",
      };
    }

    console.info("PUSH_TEST_START");
    const result = await sendNotification(
      { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
      createTestNotificationPayload(),
    );

    if (result.ok) {
      console.info("PUSH_TEST_SENT");
      return {
        sent: true as const,
        kind: "sent" as const,
        message: "Notificação de teste enviada.",
      };
    }

    if (result.kind === "invalid-subscription") {
      await notifications(context.supabase)
        .from("push_subscriptions")
        .delete()
        .eq("user_id", context.userId)
        .eq("endpoint", validated.endpoint);
      console.info("PUSH_SUBSCRIPTION_INVALID");
    } else {
      console.info("PUSH_TEST_FAILED");
    }

    return { sent: false as const, kind: result.kind, message: result.message };
  });
