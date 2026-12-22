import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const manifest = JSON.parse(fs.readFileSync("public/manifest.webmanifest", "utf8"));
assert.equal(manifest.name, "BolsoZen");
assert.equal(manifest.short_name, "BolsoZen");
assert.equal(manifest.start_url, "/");
assert.equal(manifest.scope, "/");
assert.equal(manifest.display, "standalone");
assert.deepEqual(
  manifest.icons.map((icon) => icon.src),
  ["/icons/zen-192.png", "/icons/zen-512.png"],
);
for (const icon of manifest.icons) assert.ok(fs.existsSync(`public${icon.src}`));

const sw = fs.readFileSync("public/sw.js", "utf8");
assert.match(sw, /addEventListener\("push"/);
assert.match(sw, /addEventListener\("notificationclick"/);
assert.match(sw, /ALLOWED_TARGETS/);
assert.doesNotMatch(sw, /cacheStorage|caches\./);

const source = fs.readFileSync("src/lib/notification-validation.ts", "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
new Function("module", "exports", "require", output)(module, module.exports, (name) => {
  if (name === "zod") return require("zod");
  throw new Error(`unexpected import: ${name}`);
});
const { notificationPreferencesSchema, pushSubscriptionSchema } = module.exports;
assert.equal(
  notificationPreferencesSchema.safeParse({
    dailyReminderEnabled: true,
    dailyReminderTime: "20:00",
    timezone: "America/Sao_Paulo",
  }).success,
  true,
);
assert.equal(
  notificationPreferencesSchema.safeParse({
    dailyReminderEnabled: true,
    dailyReminderTime: "25:00",
    timezone: "America/Sao_Paulo",
  }).success,
  false,
);
assert.equal(
  pushSubscriptionSchema.safeParse({
    endpoint: "https://fcm.googleapis.com/fcm/send/test-endpoint",
    keys: { p256dh: "p256dh", auth: "auth" },
  }).success,
  true,
);
assert.equal(
  pushSubscriptionSchema.safeParse({
    endpoint: "https://fcm.googleapis.com/fcm/send/test-endpoint",
    keys: { p256dh: "", auth: "auth" },
  }).success,
  false,
);
for (const blocked of [
  "https://169.254.169.254/latest/meta-data",
  "https://127.0.0.1/push",
  "https://evil.example/push",
  "http://fcm.googleapis.com/fcm/send/test",
]) {
  assert.equal(
    pushSubscriptionSchema.safeParse({
      endpoint: blocked,
      keys: { p256dh: "p256dh", auth: "auth" },
    }).success,
    false,
    `expected blocked endpoint: ${blocked}`,
  );
}
console.log("notification foundation smoke tests passed");
