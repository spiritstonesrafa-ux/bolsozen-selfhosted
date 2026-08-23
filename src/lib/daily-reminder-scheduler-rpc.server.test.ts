import { describe, expect, it } from "vitest";
import {
  canonicalFinalizePayload,
  canonicalPreparePayload,
  prepareDailyReminderBatch,
  schedulerHmacHex,
} from "./daily-reminder-scheduler-rpc.server";

const FAKE_SECRET = "fake-scheduler-secret";

describe("daily reminder scheduler RPC protocol", () => {
  it("uses unambiguous versioned prepare canonicalization", () => {
    expect(canonicalPreparePayload("2026-08-15T19:00:00.000Z", "nonce-a")).toBe(
      "v1\nprepare\n2026-08-15T19:00:00.000Z\nnonce-a",
    );
  });

  it("sorts finalize subscription IDs deterministically", () => {
    expect(
      canonicalFinalizePayload("t", "n", "B", "failed", ["d", "A", "c"]),
    ).toBe("v1\nfinalize\nt\nn\nb\nfailed\na,c,d");
  });

  it("generates deterministic SHA-256 HMAC hex", () => {
    expect(schedulerHmacHex(FAKE_SECRET, "payload")).toMatch(/^[0-9a-f]{64}$/);
    expect(schedulerHmacHex(FAKE_SECRET, "payload")).toBe(
      schedulerHmacHex(FAKE_SECRET, "payload"),
    );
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
        data: [{
          delivery_id: "delivery-1",
          subscription_id: "subscription-1",
          endpoint: "https://push.invalid/test",
          p256dh: "fake-p256dh",
          auth: "fake-auth",
          attempt_count: 1,
        }],
        error: null,
      }),
    } as never;

    await expect(
      prepareDailyReminderBatch(FAKE_SECRET, new Date("2026-08-15T19:00:00.000Z"), client),
    ).resolves.toMatchObject([{ delivery_id: "delivery-1", attempt_count: 1 }]);
  });
});
