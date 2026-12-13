import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalFinalizePayload,
  canonicalPreparePayload,
  createSchedulerRpcClient,
  prepareDailyReminderBatch,
  schedulerHmacHex,
} from "./daily-reminder-scheduler-rpc.server";

const FAKE_SECRET = "fake-scheduler-secret";

describe("daily reminder scheduler RPC protocol", () => {
  const originalUrl = process.env["SUPABASE_URL"];
  const originalKey = process.env["SUPABASE_PUBLISHABLE_KEY"];

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalUrl === undefined) delete process.env["SUPABASE_URL"];
    else process.env["SUPABASE_URL"] = originalUrl;
    if (originalKey === undefined) delete process.env["SUPABASE_PUBLISHABLE_KEY"];
    else process.env["SUPABASE_PUBLISHABLE_KEY"] = originalKey;
  });
  it("uses unambiguous versioned prepare canonicalization", () => {
    expect(canonicalPreparePayload("2026-08-15T19:00:00.000Z", "nonce-a")).toBe(
      "v1\nprepare\n2026-08-15T19:00:00.000Z\nnonce-a",
    );
  });

  it("sorts finalize subscription IDs deterministically", () => {
    expect(canonicalFinalizePayload("t", "n", "B", "failed", ["d", "A", "c"])).toBe(
      "v1\nfinalize\nt\nn\nb\nfailed\na,c,d",
    );
  });

  it("generates deterministic SHA-256 HMAC hex", () => {
    expect(schedulerHmacHex(FAKE_SECRET, "payload")).toMatch(/^[0-9a-f]{64}$/);
    expect(schedulerHmacHex(FAKE_SECRET, "payload")).toBe(schedulerHmacHex(FAKE_SECRET, "payload"));
  });

  it("sends only timestamp, nonce and signature to prepare", async () => {
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const client = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        return { data: [], error: null };
      },
    } as never;
    await prepareDailyReminderBatch(FAKE_SECRET, new Date("2026-08-15T19:00:00.000Z"), client);
    expect(calls[0]?.fn).toBe("prepare_daily_reminder_batch");
    expect(Object.keys(calls[0]?.args ?? {}).sort()).toEqual([
      "p_nonce",
      "p_signature",
      "p_timestamp",
    ]);
    expect(calls[0]?.args).not.toHaveProperty("secret");
    expect(calls[0]?.args["p_signature"]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("parses a due claim row including id and attempt_count", async () => {
    const client = {
      rpc: async () => ({
        data: [
          {
            delivery_id: "delivery-1",
            subscription_id: "subscription-1",
            endpoint: "https://push.invalid/test",
            p256dh: "fake-p256dh",
            auth: "fake-auth",
            attempt_count: 1,
          },
        ],
        error: null,
      }),
    } as never;

    await expect(
      prepareDailyReminderBatch(FAKE_SECRET, new Date("2026-08-15T19:00:00.000Z"), client),
    ).resolves.toMatchObject([{ delivery_id: "delivery-1", attempt_count: 1 }]);
  });

  it("strips opaque sb_publishable bearer header when calling scheduler RPCs", async () => {
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "sb_publishable_fake_key";
    const observedHeaders: Headers[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        observedHeaders.push(new Headers(init?.headers));
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    const client = createSchedulerRpcClient();
    await client.rpc("prepare_daily_reminder_batch", {
      p_timestamp: "2026-08-15T19:00:00.000Z",
      p_nonce: "00000000-0000-4000-8000-000000000000",
      p_signature: "a".repeat(64),
    });

    expect(observedHeaders).toHaveLength(1);
    expect(observedHeaders[0]?.get("apikey")).toBe("sb_publishable_fake_key");
    expect(observedHeaders[0]?.has("Authorization")).toBe(false);
  });
});
