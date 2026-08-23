import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dailyReminderMethodNotAllowed,
  handleDailyReminderPost,
} from "./daily-reminder-hook.server";

const TEST_SECRET = "fake-test-secret-not-a-real-secret";
const TEST_SECRET_HASH = createHash("sha256").update(TEST_SECRET).digest("hex");
const SUMMARY = {
  processed: 0,
  due: 0,
  sent: 0,
  failed: 0,
  skipped: 0,
  duplicateSkipped: 0,
};

afterEach(() => vi.restoreAllMocks());

function request(secret?: string, body?: Record<string, unknown>) {
  const init: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(secret ? { "x-notification-cron-secret": secret } : {}),
    },
  };
  if (body) init.body = JSON.stringify(body);
  return new Request("https://example.test/api/public/hooks/daily-reminder", {
    ...init,
  });
}

describe("daily reminder hook", () => {
  it("returns 401 without a secret and does not expose it", async () => {
    const process = vi.fn();
    const response = await handleDailyReminderPost(request(), {
      expectedSecretHash: TEST_SECRET_HASH,
      process,
    });
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(TEST_SECRET);
    expect(process).not.toHaveBeenCalled();
  });

  it("returns 401 for an invalid secret", async () => {
    const process = vi.fn();
    const response = await handleDailyReminderPost(request("wrong-test-value"), {
      expectedSecretHash: TEST_SECRET_HASH,
      process,
    });
    expect(response.status).toBe(401);
    expect(process).not.toHaveBeenCalled();
  });

  it("calls the engine once and ignores arbitrary body fields", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const process = vi.fn().mockResolvedValue(SUMMARY);
    const response = await handleDailyReminderPost(
      request(TEST_SECRET, { userId: "arbitrary", title: "arbitrary" }),
      { expectedSecretHash: TEST_SECRET_HASH, process, client: "controlled-client" },
    );
    expect(response.status).toBe(200);
    expect(process).toHaveBeenCalledTimes(1);
    expect(process).toHaveBeenCalledWith({
      client: "controlled-client",
    });
  });

  it("returns a sanitized 500 response", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const process = vi.fn().mockRejectedValue(new Error(`internal ${TEST_SECRET}`));
    const response = await handleDailyReminderPost(request(TEST_SECRET), {
      expectedSecretHash: TEST_SECRET_HASH,
      process,
    });
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"Falha ao processar lembretes."}');
  });

  it("fails closed when the configured hash is absent or invalid", async () => {
    const process = vi.fn();
    for (const expectedSecretHash of [undefined, "not-a-sha256", "a".repeat(64)]) {
      const response = await handleDailyReminderPost(
        request(TEST_SECRET),
        expectedSecretHash === undefined ? { process } : { expectedSecretHash, process },
      );
      expect(response.status).toBe(401);
    }
    expect(process).not.toHaveBeenCalled();
  });

  it("fails closed for a hash with invalid length", async () => {
    const response = await handleDailyReminderPost(request(TEST_SECRET), {
      expectedSecretHash: TEST_SECRET_HASH.slice(0, 62),
      process: vi.fn(),
    });
    expect(response.status).toBe(401);
  });

  it("returns explicit 405 with Allow POST", async () => {
    const response = dailyReminderMethodNotAllowed();
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
  });
});
