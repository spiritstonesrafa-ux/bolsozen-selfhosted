const ALLOWED_TARGETS = new Set(["/chat", "/dashboard", "/agenda", "/orcamentos"]);
const DEFAULT_TARGET = "/chat";

function safeTarget(value) {
  return typeof value === "string" && ALLOWED_TARGETS.has(value) ? value : DEFAULT_TARGET;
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
    self.registration.showNotification(title, {
      body,
      data: {
        type: typeof payload.type === "string" ? payload.type : "DAILY_ENTRY_REMINDER",
        target,
      },
      icon: "/icons/zen-192.png",
      badge: "/icons/zen-192.png",
    }),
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
