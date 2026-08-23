import assert from "node:assert/strict";
import {
  defaultNotificationPreferences,
  getBrowserNotificationTimeZone,
  isValidNotificationTimeZone,
  normalizeNotificationTime,
  notificationPreferencesSchema,
} from "../src/lib/notification-validation.ts";

const cases = [
  [
    "default UI time",
    () => assert.equal(defaultNotificationPreferences().dailyReminderTime, "20:00"),
  ],
  ["SQL time normalization", () => assert.equal(normalizeNotificationTime("20:00:00"), "20:00")],
  ["HH:mm accepted", () => assert.equal(normalizeNotificationTime("07:05"), "07:05")],
  ["invalid time rejected", () => assert.equal(normalizeNotificationTime("25:00"), null)],
  [
    "IANA timezone accepted",
    () => assert.equal(isValidNotificationTimeZone("America/Sao_Paulo"), true),
  ],
  ["invalid timezone rejected", () => assert.equal(isValidNotificationTimeZone("UTC-3"), false)],
  ["browser timezone valid", () => assert.equal(Boolean(getBrowserNotificationTimeZone()), true)],
  [
    "enabled requires time",
    () =>
      assert.equal(
        notificationPreferencesSchema.safeParse({
          dailyReminderEnabled: true,
          dailyReminderTime: null,
          timezone: "America/Sao_Paulo",
        }).success,
        false,
      ),
  ],
  [
    "invalid timezone rejected server-side",
    () =>
      assert.equal(
        notificationPreferencesSchema.safeParse({
          dailyReminderEnabled: true,
          dailyReminderTime: "20:00",
          timezone: "UTC-3",
        }).success,
        false,
      ),
  ],
  [
    "user_id rejected",
    () =>
      assert.equal(
        notificationPreferencesSchema.safeParse({
          dailyReminderEnabled: true,
          dailyReminderTime: "20:00",
          timezone: "America/Sao_Paulo",
          user_id: "must-not-be-accepted",
        }).success,
        false,
      ),
  ],
  [
    "disabled preserves valid time and timezone",
    () =>
      assert.equal(
        notificationPreferencesSchema.safeParse({
          dailyReminderEnabled: false,
          dailyReminderTime: "20:00",
          timezone: "America/Sao_Paulo",
        }).success,
        true,
      ),
  ],
];

for (const [, run] of cases) run();
console.log(`notification-preferences smoke: ${cases.length} passed`);
