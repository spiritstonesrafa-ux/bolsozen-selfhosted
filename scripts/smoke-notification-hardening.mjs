import assert from "node:assert/strict";
import fs from "node:fs";
import webpush from "web-push";
import {
  classifyPushError,
  createTestNotificationPayload,
  sendNotification,
} from "../src/lib/notification-push.server.ts";

const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/test-subscription",
  keys: { p256dh: "p256dh", auth: "auth" },
};
const payload = createTestNotificationPayload();
const originalSend = webpush.sendNotification;
const originalKeys = {
  publicKey: process.env.VAPID_PUBLIC_KEY,
  privateKey: process.env.VAPID_PRIVATE_KEY,
  subject: process.env.VAPID_SUBJECT,
};

function setValidConfig() {
  const keys = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = keys.publicKey;
  process.env.VAPID_PRIVATE_KEY = keys.privateKey;
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
}

async function sendWith(error) {
  webpush.sendNotification = error
    ? () => Promise.reject(error)
    : () => Promise.resolve({ statusCode: 201 });
  return sendNotification(subscription, payload);
}

setValidConfig();
assert.equal((await sendWith(null)).ok, true);
assert.equal((await sendWith({ statusCode: 404 })).kind, "invalid-subscription");
assert.equal((await sendWith({ statusCode: 410 })).kind, "invalid-subscription");
assert.equal((await sendWith({ statusCode: 429 })).kind, "transient");
assert.equal((await sendWith({ statusCode: 500 })).kind, "transient");
assert.equal((await sendWith(new Error("network"))).kind, "transient");

process.env.VAPID_PRIVATE_KEY = "invalid";
assert.equal((await sendWith(null)).kind, "config-failure");

delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VAPID_SUBJECT;
assert.equal((await sendWith(null)).kind, "not-configured");

for (const [, error, expected] of [
  ["404 terminal", { statusCode: 404 }, "SUBSCRIPTION_GONE"],
  ["410 terminal", { statusCode: 410 }, "SUBSCRIPTION_GONE"],
  ["429 temporary", { statusCode: 429 }, "TEMPORARY_FAILURE"],
  ["500 temporary", { statusCode: 500 }, "TEMPORARY_FAILURE"],
  ["network temporary", new Error("network"), "TEMPORARY_FAILURE"],
  ["401 other", { statusCode: 401 }, "OTHER_FAILURE"],
]) {
  assert.equal(classifyPushError(error), expected);
}

webpush.sendNotification = originalSend;
for (const [key, value] of Object.entries(originalKeys)) {
  if (value === undefined)
    delete process.env[
      `VAPID_${key === "publicKey" ? "PUBLIC_KEY" : key === "privateKey" ? "PRIVATE_KEY" : "SUBJECT"}`
    ];
  else
    process.env[
      `VAPID_${key === "publicKey" ? "PUBLIC_KEY" : key === "privateKey" ? "PRIVATE_KEY" : "SUBJECT"}`
    ] = value;
}

const engine = fs.readFileSync("src/lib/daily-reminder-engine.server.ts", "utf8");
const sw = fs.readFileSync("public/sw.js", "utf8");
assert.match(engine, /\.eq\("user_id", preference\.user_id\)/);
assert.match(engine, /\.eq\("endpoint", subscription\.endpoint\)/);
assert.match(sw, /ALLOWED_TARGETS/);
assert.match(sw, /event\.data\?\.json/);
assert.match(sw, /event\.notification\.close\(\)/);

console.log("notification hardening smoke: 18 passed");
