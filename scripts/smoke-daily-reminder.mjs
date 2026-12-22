import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync("src/lib/daily-reminder-engine.server.ts", "utf8");
const pureSource = source
  .slice(source.indexOf("export const DAILY_REMINDER_TYPE"))
  .replace(/export const /g, "const ")
  .replace(/export type /g, "type ")
  .replace(/export function /g, "function ")
  .replace(/export async function /g, "async function ");
const helper = `function getLocalDateParts(now, timeZone) { const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now); const value = (type) => Number(parts.find((part) => part.type === type)?.value); return { year: value("year"), month: value("month"), day: value("day") }; }`;
const output = ts.transpileModule(
  helper +
    "\n" +
    pureSource +
    "\nmodule.exports = { shouldSendDailyReminder, dailyReminderPayload, processDailyReminders };",
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const module = { exports: {} };
const sendCalls = [];
new Function("module", "exports", "sendNotification", output)(
  module,
  module.exports,
  async (...args) => {
    sendCalls.push(args);
    return { ok: true };
  },
);
const { shouldSendDailyReminder, dailyReminderPayload, processDailyReminders } = module.exports;
const at = (value) => new Date(value);

assert.equal(
  shouldSendDailyReminder({
    now: at("2026-08-13T22:59:00Z"),
    enabled: true,
    timezone: "America/Sao_Paulo",
    reminderTime: "20:00",
  }).due,
  false,
);
assert.equal(
  shouldSendDailyReminder({
    now: at("2026-08-13T23:00:07Z"),
    enabled: true,
    timezone: "America/Sao_Paulo",
    reminderTime: "20:00:00",
  }).due,
  true,
);
assert.equal(
  shouldSendDailyReminder({
    now: at("2026-08-13T23:01:00Z"),
    enabled: true,
    timezone: "America/Sao_Paulo",
    reminderTime: "20:00",
  }).due,
  true,
);
assert.equal(
  shouldSendDailyReminder({
    now: at("2026-08-13T23:02:00Z"),
    enabled: true,
    timezone: "America/Sao_Paulo",
    reminderTime: "20:00",
  }).due,
  false,
);
const rollover = shouldSendDailyReminder({
  now: at("2026-08-14T00:30:00Z"),
  enabled: true,
  timezone: "America/Sao_Paulo",
  reminderTime: "21:30",
});
assert.equal(rollover.localDate, "2026-08-13");
assert.equal(
  shouldSendDailyReminder({
    now: at("2026-08-13T23:00:00Z"),
    enabled: true,
    timezone: "Invalid/Timezone",
    reminderTime: "20:00",
  }).reason,
  "invalid-timezone",
);
assert.equal(
  shouldSendDailyReminder({
    now: at("2026-08-13T23:00:00Z"),
    enabled: false,
    timezone: "America/Sao_Paulo",
    reminderTime: "20:00",
  }).reason,
  "disabled",
);
assert.equal(
  shouldSendDailyReminder({
    now: at("2026-08-13T23:00:00Z"),
    enabled: true,
    timezone: "America/Sao_Paulo",
    reminderTime: null,
  }).reason,
  "missing-time",
);
assert.deepEqual(dailyReminderPayload(), {
  type: "DAILY_ENTRY_REMINDER",
  title: "BolsoZen",
  body: "Não esqueça de registrar os lançamentos de hoje.",
  target: "/chat",
});

const rows = [
  {
    user_id: "u1",
    daily_reminder_enabled: true,
    daily_reminder_time: "20:00:00",
    timezone: "America/Sao_Paulo",
  },
  {
    user_id: "u2",
    daily_reminder_enabled: true,
    daily_reminder_time: "20:00",
    timezone: "America/Sao_Paulo",
  },
  {
    user_id: "u3",
    daily_reminder_enabled: true,
    daily_reminder_time: "20:00",
    timezone: "America/Sao_Paulo",
  },
  {
    user_id: "u4",
    daily_reminder_enabled: true,
    daily_reminder_time: "20:00",
    timezone: "America/Sao_Paulo",
  },
];
const deliveries = new Set();
const subscriptions = {
  u1: [
    { endpoint: "device-a", p256dh: "p1", auth: "a1" },
    { endpoint: "device-b", p256dh: "p2", auth: "a2" },
  ],
  u2: [{ endpoint: "device-c", p256dh: "p3", auth: "a3" }],
  u3: [],
  u4: [
    { endpoint: "device-d-success", p256dh: "p4", auth: "a4" },
    { endpoint: "device-e-failure", p256dh: "p5", auth: "a5" },
  ],
};
const fake = {
  async rpc(name, args) {
    assert.equal(name, "claim_daily_reminder_delivery");
    const id = [args.p_user_id, args.p_notification_type, args.p_local_date].join(":");
    if (deliveries.has(id)) return { data: [], error: null };
    deliveries.add(id);
    return { data: [{ id }], error: null };
  },
  from(table) {
    const state = { table, filters: {} };
    const query = {
      select: () => query,
      eq: (key, value) => {
        state.filters[key] = value;
        return query;
      },
      order: (key) => {
        state.sort = key;
        return query;
      },
      gt: (key, value) => {
        state.cursor = value;
        assert.equal(key, state.sort);
        return query;
      },
      limit: (n) => {
        state.limit = n;
        return query;
      },
      update: (value) => {
        state.update = value;
        return query;
      },
      maybeSingle: async () => {
        if (state.update) return { data: {}, error: null };
        return { data: null, error: null };
      },
      then: (resolve) => {
        if (state.table === "notification_preferences")
          return resolve({
            data: rows
              .filter((row) => !state.cursor || row.user_id > state.cursor)
              .sort((a, b) => a[state.sort].localeCompare(b[state.sort]))
              .slice(0, state.limit),
            error: null,
          });
        if (state.table === "push_subscriptions")
          return resolve({ data: subscriptions[state.filters.user_id] ?? [], error: null });
        return resolve({ data: null, error: null });
      },
    };
    return query;
  },
};
const testSender = async (subscription, payload) => {
  sendCalls.push([subscription, payload]);
  return subscription.endpoint === "device-e-failure"
    ? { ok: false, kind: "transient", message: "mock failure" }
    : { ok: true };
};
const first = await processDailyReminders({
  client: fake,
  batchSize: 2,
  now: at("2026-08-13T23:00:00Z"),
  sender: testSender,
});
assert.deepEqual(first, {
  processed: 4,
  due: 4,
  sent: 3,
  failed: 0,
  skipped: 1,
  duplicateSkipped: 0,
});
assert.equal(sendCalls.length, 5);
assert.deepEqual(sendCalls[0][0], { endpoint: "device-a", keys: { p256dh: "p1", auth: "a1" } });
const second = await processDailyReminders({
  client: fake,
  batchSize: 2,
  now: at("2026-08-13T23:00:00Z"),
  sender: testSender,
});
assert.equal(second.duplicateSkipped, 3);
assert.equal(second.skipped, 1);
assert.equal(sendCalls.length, 5);
rows.push({ ...rows[0], user_id: "u5" });
subscriptions.u5 = [
  { endpoint: "device-failure-a", p256dh: "p6", auth: "a6" },
  { endpoint: "device-failure-b", p256dh: "p7", auth: "a7" },
];
const allFail = await processDailyReminders({
  client: fake,
  batchSize: 2,
  now: at("2026-08-13T23:00:00Z"),
  sender: async (subscription, payload) => {
    sendCalls.push([subscription, payload]);
    return { ok: false, kind: "transient", message: "mock failure" };
  },
});
assert.equal(allFail.failed, 1);
assert.equal(sendCalls.length, 7);
console.log("daily reminder smoke tests passed (21 cases)");
