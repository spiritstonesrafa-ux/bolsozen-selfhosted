import { createHash, timingSafeEqual } from "node:crypto";
import { processDailyReminders } from "@/lib/daily-reminder-engine.server";

function secretMatches(received: string | null, expectedHash: string | undefined): boolean {
  if (!received || !expectedHash || !/^[0-9a-f]{64}$/i.test(expectedHash)) return false;

  const receivedHash = createHash("sha256").update(received, "utf8").digest();
  const expectedBytes = Buffer.from(expectedHash, "hex");
  return (
    expectedBytes.length === receivedHash.length && timingSafeEqual(receivedHash, expectedBytes)
  );
}

export function dailyReminderMethodNotAllowed() {
  return Response.json(
    { error: "Método não permitido" },
    { status: 405, headers: { Allow: "POST" } },
  );
}

export async function handleDailyReminderPost(
  request: Request,
  options: {
    expectedSecretHash?: string;
    process?: typeof processDailyReminders;
    client?: unknown;
  } = {},
) {
  const secret = request.headers.get("x-notification-cron-secret");
  const expectedSecretHash =
    options.expectedSecretHash ?? process.env["NOTIFICATION_CRON_SECRET_SHA256"];
  if (!secretMatches(secret, expectedSecretHash)) {
    return Response.json({ error: "Não autorizado" }, { status: 401 });
  }

  try {
    const processOptions =
      options.client === undefined
        ? { schedulerSecret: secret as string }
        : { client: options.client };
    const summary = await (options.process ?? processDailyReminders)(processOptions);
    console.info(
      `[REMINDER_JOB_FINISH] processed=${summary.processed} due=${summary.due} sent=${summary.sent} failed=${summary.failed} skipped=${summary.skipped} duplicateSkipped=${summary.duplicateSkipped}`,
    );
    return Response.json(summary, { status: 200 });
  } catch {
    console.error("[REMINDER_JOB_FAILED] processing_error");
    return Response.json({ error: "Falha ao processar lembretes." }, { status: 500 });
  }
}
