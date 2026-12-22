import { z } from "zod";

export const notificationPreferencesSchema = z
  .object({
    dailyReminderEnabled: z.boolean(),
    dailyReminderTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horário inválido.")
      .nullable()
      .optional(),
    timezone: z.string().min(1).max(100).nullable().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.dailyReminderEnabled && !value.dailyReminderTime) {
      context.addIssue({
        code: "custom",
        path: ["dailyReminderTime"],
        message: "Horário obrigatório.",
      });
    }
    if (!value.timezone) {
      if (value.dailyReminderEnabled) {
        context.addIssue({
          code: "custom",
          path: ["timezone"],
          message: "Timezone inválido.",
        });
      }
      return;
    }
    try {
      Intl.DateTimeFormat("en-US", { timeZone: value.timezone }).format();
    } catch {
      context.addIssue({
        code: "custom",
        path: ["timezone"],
        message: "Timezone inválido.",
      });
    }
  });

const ALLOWED_PUSH_EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
  "web.push.apple.com",
]);

const ALLOWED_PUSH_HOST_SUFFIXES = [
  ".notify.windows.com",
  ".push.apple.com",
  ".push.samsungosp.com",
  ".push.services.mozilla.com",
];

export function isAllowedPushEndpointUrl(value: string): boolean {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== "443") return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (ALLOWED_PUSH_EXACT_HOSTS.has(host)) return true;
  return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().refine(isAllowedPushEndpointUrl, "Endpoint inválido."),
  keys: z.object({ p256dh: z.string().min(1).max(500), auth: z.string().min(1).max(500) }),
  userAgent: z.string().max(500).optional(),
});

export function defaultNotificationPreferences() {
  return { dailyReminderEnabled: false, dailyReminderTime: "20:00", timezone: null };
}

export function normalizeNotificationTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${match[1]}:${match[2]}`;
}

export function isValidNotificationTimeZone(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

export function getBrowserNotificationTimeZone(): string | null {
  if (typeof Intl === "undefined") return null;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isValidNotificationTimeZone(timezone) ? timezone : null;
}
