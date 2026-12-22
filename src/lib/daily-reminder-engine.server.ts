import { getLocalDateParts } from "@/lib/local-date";
import {
  sendNotification,
  type PushSendResult,
  type StoredPushSubscription,
} from "@/lib/notification-push.server";
import {
  finalizeDailyReminderDelivery,
  prepareDailyReminderBatch,
  type PreparedReminderSubscription,
} from "@/lib/daily-reminder-scheduler-rpc.server";

export const DAILY_REMINDER_TYPE = "DAILY_ENTRY_REMINDER" as const;
export const DAILY_REMINDER_PATH = "/chat" as const;
export const DEFAULT_REMINDER_TOLERANCE_MINUTES = 1;
export const DEFAULT_REMINDER_BATCH_SIZE = 100;
export const DEFAULT_REMINDER_MAX_USERS = 500;
export const MAX_DELIVERY_ATTEMPTS = 2;
export const STALE_PENDING_SECONDS = 45;

export type DailyReminderPayload = {
  type: typeof DAILY_REMINDER_TYPE;
  title: "BolsoZen";
  body: "Não esqueça de registrar os lançamentos de hoje.";
  target: typeof DAILY_REMINDER_PATH;
};

export type ReminderPreference = {
  user_id: string;
  daily_reminder_enabled: boolean;
  daily_reminder_time: string | null;
  timezone: string | null;
};

export type ReminderDecision = {
  due: boolean;
  localDate: string | null;
  localMinute: number | null;
  reason?: "disabled" | "missing-time" | "invalid-timezone" | "missing-timezone" | "not-due";
};

type NotificationQuery = {
  select(columns: string): NotificationQuery;
  eq(column: string, value: string | boolean): NotificationQuery;
  gt(column: string, value: string): NotificationQuery;
  order(column: string, options: { ascending: boolean }): NotificationQuery;
  limit(value: number): NotificationQuery;
  update(values: Record<string, unknown>): NotificationQuery;
  delete(): NotificationQuery;
  maybeSingle(): Promise<{ data: Record<string, unknown> | null; error: NotificationError | null }>;
};

type NotificationError = { code?: string; message?: string } | null;
type NotificationClient = {
  from(table: string): NotificationQuery;
  rpc(
    fn: "claim_daily_reminder_delivery",
    args: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown>[] | null; error: NotificationError }>;
};
export type ReminderSender = (
  subscription: StoredPushSubscription,
  payload: DailyReminderPayload,
) => Promise<PushSendResult>;

function tableClient(client: unknown): NotificationClient {
  return client as NotificationClient;
}

async function runQuery<T>(query: unknown): Promise<T> {
  return (await query) as T;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function parseReminderTime(value: string | null): number | null {
  if (!value) return null;
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function strictLocalMinute(
  now: Date,
  timezone: string | null,
): {
  date: string;
  minute: number;
} | null {
  if (!timezone?.trim()) return null;
  try {
    const parts = getLocalDateParts(now, timezone);
    const timeParts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    const value = (type: string) => Number(timeParts.find((part) => part.type === type)?.value);
    const hour = value("hour");
    const minute = value("minute");
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23) return null;
    return {
      date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
      minute: hour * 60 + minute,
    };
  } catch {
    return null;
  }
}

export function shouldSendDailyReminder({
  now,
  enabled,
  timezone,
  reminderTime,
  toleranceMinutes = DEFAULT_REMINDER_TOLERANCE_MINUTES,
}: {
  now: Date;
  enabled: boolean;
  timezone: string | null;
  reminderTime: string | null;
  toleranceMinutes?: number;
}): ReminderDecision {
  if (!enabled) return { due: false, localDate: null, localMinute: null, reason: "disabled" };
  const targetMinute = parseReminderTime(reminderTime);
  if (targetMinute === null)
    return { due: false, localDate: null, localMinute: null, reason: "missing-time" };
  const local = strictLocalMinute(now, timezone);
  if (!local) return { due: false, localDate: null, localMinute: null, reason: "invalid-timezone" };
  const tolerance = Math.max(0, Math.min(5, Math.floor(toleranceMinutes)));
  const due = local.minute >= targetMinute && local.minute <= targetMinute + tolerance;
  return {
    due,
    localDate: local.date,
    localMinute: local.minute,
    ...(due ? {} : { reason: "not-due" as const }),
  };
}

export function dailyReminderPayload(): DailyReminderPayload {
  return {
    type: DAILY_REMINDER_TYPE,
    title: "BolsoZen",
    body: "Não esqueça de registrar os lançamentos de hoje.",
    target: DAILY_REMINDER_PATH,
  };
}

function subscriptionFromRow(row: Record<string, unknown>): StoredPushSubscription | null {
  if (
    typeof row["endpoint"] !== "string" ||
    typeof row["p256dh"] !== "string" ||
    typeof row["auth"] !== "string"
  ) {
    return null;
  }
  return {
    endpoint: row["endpoint"],
    keys: { p256dh: row["p256dh"], auth: row["auth"] },
  };
}

async function claimDelivery(
  client: NotificationClient,
  userId: string,
  localDate: string,
  now: Date,
) {
  const result = await client.rpc("claim_daily_reminder_delivery", {
    p_user_id: userId,
    p_notification_type: DAILY_REMINDER_TYPE,
    p_local_date: localDate,
    p_now: now.toISOString(),
    p_max_attempts: MAX_DELIVERY_ATTEMPTS,
    p_stale_after_seconds: STALE_PENDING_SECONDS,
  });
  const row = result.data?.[0];
  if (result.error) return { claimed: false as const, duplicate: false as const };
  if (!row?.["id"]) return { claimed: false as const, duplicate: true as const };
  return {
    claimed: true as const,
    id: String(row["id"]),
  };
}

async function finishDelivery(
  client: NotificationClient,
  id: string,
  status: "sent" | "failed",
  exhaustAttempts = false,
) {
  await client
    .from("notification_deliveries")
    .update({
      status,
      ...(status === "sent" ? { sent_at: new Date().toISOString() } : {}),
      ...(exhaustAttempts ? { attempt_count: MAX_DELIVERY_ATTEMPTS } : {}),
    })
    .eq("id", id)
    .maybeSingle();
}

export type DailyReminderSummary = {
  processed: number;
  due: number;
  sent: number;
  failed: number;
  skipped: number;
  duplicateSkipped: number;
};

export async function processDailyReminders({
  client,
  schedulerSecret,
  now,
  sender = async (subscription, payload) => sendNotification(subscription, payload as never),
  batchSize = DEFAULT_REMINDER_BATCH_SIZE,
  maxUsers = DEFAULT_REMINDER_MAX_USERS,
}: {
  client?: unknown;
  schedulerSecret?: string;
  now?: Date;
  sender?: ReminderSender;
  batchSize?: number;
  maxUsers?: number;
}): Promise<DailyReminderSummary> {
  const hasFixedNow = now !== undefined;
  const startNow = now ?? new Date();
  if (!client) {
    if (!schedulerSecret) throw new Error("Daily reminder scheduler authentication unavailable.");
    const prepared = await prepareDailyReminderBatch(schedulerSecret, startNow);
    const grouped = new Map<string, PreparedReminderSubscription[] | undefined>();
    for (const row of prepared) {
      const current = grouped.get(row.delivery_id) ?? [];
      current.push(row);
      grouped.set(row.delivery_id, current);
    }
    const summary: DailyReminderSummary = {
      processed: grouped.size,
      due: grouped.size,
      sent: 0,
      failed: 0,
      skipped: 0,
      duplicateSkipped: 0,
    };
    for (const [deliveryId, subscriptions] of grouped) {
      let successCount = 0;
      const expiredIds: string[] = [];
      for (const subscription of subscriptions ?? []) {
        try {
          const result = await (
            sender ?? (async (row, body) => sendNotification(row, body as never))
          )(
            {
              endpoint: subscription.endpoint,
              keys: { p256dh: subscription.p256dh, auth: subscription.auth },
            },
            dailyReminderPayload(),
          );
          if (result.ok) successCount += 1;
          else if (result.kind === "invalid-subscription")
            expiredIds.push(subscription.subscription_id);
        } catch {
          // A failed device is represented by the delivery-level result below.
        }
      }
      const result = successCount > 0 ? "sent" : "failed";
      try {
        await finalizeDailyReminderDelivery(
          schedulerSecret,
          hasFixedNow ? startNow : new Date(),
          deliveryId,
          result,
          expiredIds,
        );
      } catch (error) {
        console.error(
          "[DAILY_REMINDER_FINALIZE_ERROR] type=" +
            (error instanceof Error ? error.name : "unknown"),
        );
      }
      if (result === "sent") summary.sent += 1;
      else summary.failed += 1;
    }
    return summary;
  }
  const db = tableClient(client);
  now = startNow;
  const summary: DailyReminderSummary = {
    processed: 0,
    due: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    duplicateSkipped: 0,
  };
  const payload = dailyReminderPayload();
  const pageSize = Math.max(1, Math.min(100, Math.floor(batchSize)));
  const userLimit = Math.max(1, Math.min(500, Math.floor(maxUsers)));
  let lastUserId: string | null = null;

  while (summary.processed < userLimit) {
    let preferencesQuery = db
      .from("notification_preferences")
      .select("user_id, daily_reminder_enabled, daily_reminder_time, timezone")
      .eq("daily_reminder_enabled", true)
      .order("user_id", { ascending: true });
    if (lastUserId) preferencesQuery = preferencesQuery.gt("user_id", lastUserId);
    const remaining = userLimit - summary.processed;
    const { data, error } = await runQuery<{
      data: Record<string, unknown>[] | null;
      error: NotificationError;
    }>(preferencesQuery.limit(Math.min(pageSize, remaining)));
    if (error) throw new Error("Não foi possível carregar as preferências de notificação.");
    const preferences = data ?? [];
    if (preferences.length === 0) break;

    for (const row of preferences) {
      const preference = row as unknown as ReminderPreference;
      lastUserId = preference.user_id;
      summary.processed += 1;
      const decision = shouldSendDailyReminder({
        now,
        enabled: preference.daily_reminder_enabled,
        timezone: preference.timezone,
        reminderTime: preference.daily_reminder_time,
      });
      if (!decision.due || !decision.localDate) {
        summary.skipped += 1;
        continue;
      }
      summary.due += 1;
      const subscriptionsResult = await runQuery<{
        data: Record<string, unknown>[] | null;
        error: NotificationError;
      }>(
        db
          .from("push_subscriptions")
          .select("endpoint, p256dh, auth")
          .eq("user_id", preference.user_id)
          .limit(50),
      );
      if (subscriptionsResult.error) {
        summary.failed += 1;
        continue;
      }
      const subscriptions = (subscriptionsResult.data ?? [])
        .map(subscriptionFromRow)
        .filter((subscription): subscription is StoredPushSubscription => Boolean(subscription));
      if (subscriptions.length === 0) {
        summary.skipped += 1;
        continue;
      }
      const claim = await claimDelivery(db, preference.user_id, decision.localDate, now);
      if (!claim.claimed) {
        if (claim.duplicate) summary.duplicateSkipped += 1;
        else summary.failed += 1;
        continue;
      }
      let successCount = 0;
      let transientFailure = false;
      for (const subscription of subscriptions) {
        try {
          const result = await sender(subscription, payload);
          if (result.ok) {
            successCount += 1;
          } else if (result.kind === "invalid-subscription") {
            await db
              .from("push_subscriptions")
              .delete()
              .eq("user_id", preference.user_id)
              .eq("endpoint", subscription.endpoint)
              .maybeSingle();
          } else if (result.kind === "transient") {
            transientFailure = true;
          }
        } catch {
          transientFailure = true;
        }
      }
      const status = successCount > 0 ? "sent" : "failed";
      await finishDelivery(db, claim.id, status, status === "failed" && !transientFailure);
      if (status === "sent") summary.sent += 1;
      else summary.failed += 1;
    }
    if (preferences.length < Math.min(pageSize, remaining)) break;
  }
  return summary;
}
