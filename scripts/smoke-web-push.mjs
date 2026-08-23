import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const clientSource = fs.readFileSync("src/lib/notification-push.browser.ts", "utf8");
const clientOutput = ts.transpileModule(clientSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const clientModule = { exports: {} };
globalThis.window = {
  isSecureContext: true,
  atob: (value) => Buffer.from(value, "base64").toString("binary"),
};
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
new Function("module", "exports", clientOutput)(clientModule, clientModule.exports);

const { urlBase64ToUint8Array, getNotificationFeatureState } = clientModule.exports;
assert.deepEqual([...urlBase64ToUint8Array("AQID")], [1, 2, 3]);
assert.equal(getNotificationFeatureState("default"), "unsupported");

const serverSource = fs.readFileSync("src/lib/notification-push.server.ts", "utf8");
assert.match(serverSource, /VAPID_PUBLIC_KEY/);
assert.match(serverSource, /VAPID_PRIVATE_KEY/);
assert.match(serverSource, /createTestNotificationPayload/);
assert.match(serverSource, /TEST_NOTIFICATION/);
assert.doesNotMatch(fs.readFileSync("public/sw.js", "utf8"), /caches\./);
assert.doesNotMatch(fs.readFileSync(".env.example", "utf8"), /VAPID_PRIVATE_KEY=(?!$)/m);
assert.equal(require("web-push/package.json").version, "3.6.7");
console.log("web push smoke tests passed");
