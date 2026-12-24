const ALLOWED_TARGETS = new Set(["/chat", "/dashboard", "/agenda", "/orcamentos"]);
const DEFAULT_TARGET = "/chat";

function safeTarget(value) {
  return typeof value === "string" && ALLOWED_TARGETS.has(value) ? value : DEFAULT_TARGET;
}

// Only silence the system alert if the focused app actually started its sound.
async function playInForeground() {
  try {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const focused = windows.find(
      (client) => client.focused && client.visibilityState === "visible",
    );
    if (!focused) return false;
    const { port1, port2 } = new MessageChannel();
    return await new Promise((resolve) => {
      function finish(played) {
        clearTimeout(timeout);
        port1.close();
        resolve(played);
      }
      const timeout = setTimeout(() => finish(false), 600);
      port1.onmessage = (event) => finish(event.data === true);
      focused.postMessage({ type: "bolsozen:push-sound", deadline: Date.now() + 500 }, [port2]);
    });
  } catch {
    return false;
  }
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data?.json() ?? {};
  } catch {
    payload = {};
  }

  const title = typeof payload.title === "string" ? payload.title : "BolsoZen";
  const body =
    typeof payload.body === "string"
      ? payload.body
      : "Não esqueça de registrar os lançamentos de hoje.";
  const target = safeTarget(payload.target);

  event.waitUntil(
    playInForeground().then((played) =>
      self.registration.showNotification(title, {
        body,
        ...(played ? { silent: true } : {}),
        data: {
          type: typeof payload.type === "string" ? payload.type : "DAILY_ENTRY_REMINDER",
          target,
        },
        icon: "/icons/zen-192.png",
        badge: "/icons/zen-192.png",
      }),
    ),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = safeTarget(event.notification.data?.target);
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((client) => "focus" in client);
      if (existing) {
        return existing
          .navigate(new URL(target, self.registration.scope).href)
          .then((client) => client?.focus());
      }
      return self.clients.openWindow(new URL(target, self.registration.scope).href);
    }),
  );
});
