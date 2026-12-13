export type NotificationFeatureState =
  | "unsupported"
  | "insecure"
  | "default"
  | "denied"
  | "granted-not-subscribed"
  | "granted-subscribed";

export type ClientPushSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent: string;
};

export function getNotificationFeatureState(
  permission: NotificationPermission | undefined = typeof Notification === "undefined"
    ? undefined
    : Notification.permission,
): NotificationFeatureState {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "unsupported";
  if (!window.isSecureContext) return "insecure";
  if (!window.Notification || !navigator.serviceWorker || !window.PushManager) {
    return "unsupported";
  }
  if (permission === "denied") return "denied";
  if (permission === "default") return "default";
  return "granted-not-subscribed";
}

export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

export async function getReadyPushSubscription(): Promise<PushSubscription | null> {
  const state = getNotificationFeatureState();
  if (state === "unsupported" || state === "insecure" || state === "denied") return null;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

export async function subscribeCurrentDevice(publicKey: string): Promise<PushSubscription> {
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  if (existing) return existing;
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });
}

export function serializePushSubscription(subscription: PushSubscription): ClientPushSubscription {
  const json = subscription.toJSON();
  const p256dh = json.keys?.["p256dh"];
  const auth = json.keys?.["auth"];
  if (!json.endpoint || !p256dh || !auth) {
    throw new Error("Não foi possível preparar a inscrição deste dispositivo.");
  }
  return {
    endpoint: json.endpoint,
    keys: { p256dh, auth },
    userAgent: navigator.userAgent,
  };
}

export async function unsubscribeCurrentDevice(subscription: PushSubscription | null) {
  if (!subscription) return true;
  return subscription.unsubscribe();
}
