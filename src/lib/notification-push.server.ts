import webpush from "web-push";
import { isAllowedPushEndpointUrl } from "./notification-validation.ts";

export const PUSH_REQUEST_TIMEOUT_MS = 20_000;

export type VapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

export type StoredPushSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type TestNotificationPayload = {
  type: "TEST_NOTIFICATION";
  title: "BolsoZen";
  body: string;
  target: "/chat";
};

export type PushSendResult =
  | { ok: true }
  | {
      ok: false;
      kind:
        | "not-configured"
        | "config-failure"
        | "invalid-subscription"
        | "transient"
        | "other-failure";
      message: string;
    };

export type PushFailureClass =
  "SUCCESS" | "SUBSCRIPTION_GONE" | "TEMPORARY_FAILURE" | "CONFIG_FAILURE" | "OTHER_FAILURE";

function statusCodeOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("statusCode" in error)) return undefined;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  return typeof statusCode === "number" ? statusCode : undefined;
}

export function classifyPushError(error: unknown): PushFailureClass {
  const statusCode = statusCodeOf(error);
  if (statusCode === 404 || statusCode === 410) return "SUBSCRIPTION_GONE";
  if (statusCode === 429 || (statusCode !== undefined && statusCode >= 500)) {
    return "TEMPORARY_FAILURE";
  }
  return statusCode === undefined ? "TEMPORARY_FAILURE" : "OTHER_FAILURE";
}

export function getVapidConfig(): VapidConfig | null {
  const publicKey = process.env["VAPID_PUBLIC_KEY"]?.trim();
  const privateKey = process.env["VAPID_PRIVATE_KEY"]?.trim();
  const subject = process.env["VAPID_SUBJECT"]?.trim();
  if (!publicKey || !privateKey || !subject) return null;

  try {
    const parsedSubject = new URL(subject);
    if (parsedSubject.protocol !== "https:" && parsedSubject.protocol !== "mailto:") return null;
  } catch {
    return null;
  }

  return { publicKey, privateKey, subject };
}

export function getVapidPublicConfig() {
  const config = getVapidConfig();
  return config
    ? { configured: true as const, publicKey: config.publicKey }
    : { configured: false as const };
}

export function sendNotification(
  subscription: StoredPushSubscription,
  payload: TestNotificationPayload,
): Promise<PushSendResult> {
  if (!isAllowedPushEndpointUrl(subscription.endpoint)) {
    return Promise.resolve({
      ok: false,
      kind: "other-failure",
      message: "Endpoint de notificação não permitido.",
    });
  }
  const config = getVapidConfig();
  if (!config) {
    console.warn("PUSH_CONFIG_FAILURE");
    return Promise.resolve({ ok: false, kind: "not-configured", message: "Push não configurado." });
  }

  try {
    webpush.setVapidDetails(config.subject, config.publicKey, config.privateKey);
  } catch {
    console.warn("PUSH_CONFIG_FAILURE");
    return Promise.resolve({
      ok: false,
      kind: "config-failure" as const,
      message: "Push nao configurado corretamente.",
    });
  }
  return webpush
    .sendNotification(subscription, JSON.stringify(payload), { timeout: PUSH_REQUEST_TIMEOUT_MS })
    .then(() => {
      console.info("PUSH_SEND_SUCCESS");
      return { ok: true as const };
    })
    .catch((error: unknown) => {
      const failureClass = classifyPushError(error);
      if (failureClass === "SUBSCRIPTION_GONE") {
        console.warn("PUSH_SUBSCRIPTION_GONE");
        return {
          ok: false as const,
          kind: "invalid-subscription" as const,
          message: "A inscricao deste dispositivo expirou. Ative as notificacoes novamente.",
        };
      }
      if (failureClass === "TEMPORARY_FAILURE") {
        console.warn("PUSH_SEND_TEMPORARY_FAILURE");
        return {
          ok: false as const,
          kind: "transient" as const,
          message: "Nao foi possivel enviar a notificacao agora.",
        };
      }
      return {
        ok: false as const,
        kind: "other-failure" as const,
        message: "Nao foi possivel enviar a notificacao agora.",
      };
    });
}

export function createTestNotificationPayload(): TestNotificationPayload {
  return {
    type: "TEST_NOTIFICATION",
    title: "BolsoZen",
    body: "As notificações do BolsoZen estão funcionando.",
    target: "/chat",
  };
}
