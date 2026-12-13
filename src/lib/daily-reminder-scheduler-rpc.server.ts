import { createHmac, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseFetch } from "@/integrations/supabase/fetch";
import type { Database } from "@/integrations/supabase/types";

export const SCHEDULER_HMAC_VERSION = "v1";
export const SCHEDULER_MAX_CLOCK_SKEW_SECONDS = 120;

type SchedulerRpcClient = ReturnType<typeof createSchedulerRpcClient>;

export type PreparedReminderSubscription = {
  delivery_id: string;
  subscription_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  attempt_count: number;
};

function canonical(parts: string[]): string {
  return parts.join("\n");
}

export function canonicalPreparePayload(timestamp: string, nonce: string): string {
  return canonical([SCHEDULER_HMAC_VERSION, "prepare", timestamp, nonce]);
}

export function canonicalFinalizePayload(
  timestamp: string,
  nonce: string,
  deliveryId: string,
  result: "sent" | "failed",
  expiredSubscriptionIds: string[],
): string {
  const sortedIds = [...expiredSubscriptionIds].map((id) => id.toLowerCase()).sort();
  return canonical([
    SCHEDULER_HMAC_VERSION,
    "finalize",
    timestamp,
    nonce,
    deliveryId.toLowerCase(),
    result,
    sortedIds.join(","),
  ]);
}

export function schedulerHmacHex(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function createSchedulerRpcClient(): ReturnType<typeof createClient<Database>> {
  const url = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_PUBLISHABLE_KEY"];
  if (!url || !key) throw new Error("Missing scheduler Supabase client configuration.");
  return createClient<Database>(url, key, {
    global: { fetch: createSupabaseFetch(key) },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function signedPrepareRequest(secret: string, timestamp: string) {
  const nonce = randomUUID();
  const payload = canonicalPreparePayload(timestamp, nonce);
  return { nonce, signature: schedulerHmacHex(secret, payload) };
}

export async function prepareDailyReminderBatch(
  secret: string,
  timestamp: Date,
  client?: SchedulerRpcClient,
): Promise<PreparedReminderSubscription[]> {
  const timestampIso = timestamp.toISOString();
  const { nonce, signature } = signedPrepareRequest(secret, timestampIso);
  const { data, error } = await (client ?? createSchedulerRpcClient()).rpc(
    "prepare_daily_reminder_batch" as never,
    {
      p_timestamp: timestampIso,
      p_nonce: nonce,
      p_signature: signature,
    } as never,
  );
  if (error) throw new Error("Daily reminder preparation failed.");
  return (data ?? []) as unknown as PreparedReminderSubscription[];
}

export async function finalizeDailyReminderDelivery(
  secret: string,
  timestamp: Date,
  deliveryId: string,
  result: "sent" | "failed",
  expiredSubscriptionIds: string[],
  client?: SchedulerRpcClient,
): Promise<void> {
  const timestampIso = timestamp.toISOString();
  const nonce = randomUUID();
  const signature = schedulerHmacHex(
    secret,
    canonicalFinalizePayload(timestampIso, nonce, deliveryId, result, expiredSubscriptionIds),
  );
  const { error } = await (client ?? createSchedulerRpcClient()).rpc(
    "finalize_daily_reminder_delivery" as never,
    {
      p_timestamp: timestampIso,
      p_nonce: nonce,
      p_signature: signature,
      p_delivery_id: deliveryId,
      p_result: result,
      p_expired_subscription_ids: expiredSubscriptionIds,
    } as never,
  );
  if (error) throw new Error("Daily reminder finalization failed.");
}
