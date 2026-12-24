import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";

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
async function deliver(windows) {
  const listeners = {};
  const shown = [];
  const self = {
    clients: { matchAll: async () => windows },
    registration: { showNotification: (title, options) => shown.push({ title, ...options }) },
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
  };
  runInNewContext(fs.readFileSync("public/sw.js", "utf8"), {
    self,
    MessageChannel,
    setTimeout,
    clearTimeout,
  });
  let pending;
  listeners.push({
    data: { json: () => ({ title: "BolsoZen", body: "Teste", target: "/agenda" }) },
    waitUntil: (task) => {
      pending = task;
    },
  });
  await pending;
  assert.equal(shown.length, 1);
  assert.equal(shown[0].body, "Teste");
  assert.equal(shown[0].data.target, "/agenda");
  return shown[0];
}

const messages = [];
function client(played) {
  return {
    focused: true,
    visibilityState: "visible",
    postMessage(message, [port]) {
      messages.push(message.type);
      if (played !== undefined) port.postMessage(played);
      port.close();
    },
  };
}
assert.equal((await deliver([])).silent, undefined);
assert.equal(
  (
    await deliver([
      { ...client(true), visibilityState: "hidden" },
      { ...client(true), focused: false },
    ])
  ).silent,
  undefined,
);
assert.equal(messages.length, 0);
assert.equal((await deliver([client(true), client(true)])).silent, true);
assert.deepEqual(messages, ["bolsozen:push-sound"]);
assert.equal((await deliver([client(false)])).silent, undefined);
assert.equal((await deliver([client(undefined)])).silent, undefined);
console.log("web push smoke tests passed");
