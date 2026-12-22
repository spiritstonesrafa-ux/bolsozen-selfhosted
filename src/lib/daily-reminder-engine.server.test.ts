import { describe, expect, it } from "vitest";
import {
  DAILY_REMINDER_TYPE,
  MAX_DELIVERY_ATTEMPTS,
  STALE_PENDING_SECONDS,
  processDailyReminders,
  shouldSendDailyReminder,
} from "./daily-reminder-engine.server";
import { classifyPushError } from "./notification-push.server";

const NOW = new Date("2026-08-15T23:00:00.000Z");
const LOCAL_DATE = "2026-08-15";

type Row = Record<string, unknown>;
type Delivery = Row & {
  id: string;
  user_id: string;
  notification_type: string;
  local_date: string;
  status: "pending" | "sent" | "failed";
  attempt_count: number;
  last_attempt_at: string | null;
  sent_at: string | null;
};

class FakeQuery implements PromiseLike<{ data: Row[] | null; error: null }> {
  private filters: Array<[string, "eq" | "gt", unknown]> = [];
  private limitValue = Number.POSITIVE_INFINITY;
  private operation: "select" | "update" | "delete" = "select";
  private updateValues: Row = {};

  constructor(
    private db: FakeNotificationClient,
    private table: string,
  ) {}

  select() {
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push([column, "eq", value]);
    return this;
  }
  gt(column: string, value: string) {
    this.filters.push([column, "gt", value]);
    return this;
  }
  order() {
    return this;
  }
  limit(value: number) {
    this.limitValue = value;
    return this;
  }
  update(values: Row) {
    this.operation = "update";
    this.updateValues = values;
    return this;
  }
  delete() {
    this.operation = "delete";
    return this;
  }
  private matches(row: Row) {
    return this.filters.every(([column, operator, value]) =>
      operator === "eq" ? row[column] === value : String(row[column]) > String(value),
    );
  }
  private execute() {
    const rows = this.db.rows(this.table);
    if (this.operation === "delete") {
      const removed = rows.filter((row) => this.matches(row));
      this.db.setRows(
        this.table,
        rows.filter((row) => !this.matches(row)),
      );
      return { data: removed, error: null };
    }
    if (this.operation === "update") {
      const updated = rows.filter((row) => this.matches(row));
      updated.forEach((row) => Object.assign(row, this.updateValues));
      return { data: updated, error: null };
    }
    return {
      data: rows
        .filter((row) => this.matches(row))
        .sort((a, b) => String(a["user_id"] ?? "").localeCompare(String(b["user_id"] ?? "")))
        .slice(0, this.limitValue),
      error: null,
    };
  }
  maybeSingle() {
    const result = this.execute();
    return Promise.resolve({ data: result.data[0] ?? null, error: null });
  }
  then<TResult1 = { data: Row[] | null; error: null }, TResult2 = never>(
    onfulfilled?:
      ((value: { data: Row[] | null; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ) {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
  }
}

class FakeNotificationClient {
  preferences: Row[] = [];
  subscriptions: Row[] = [];
  deliveries: Delivery[] = [];
  nextId = 1;

  rows(table: string): Row[] {
    if (table === "notification_preferences") return this.preferences;
    if (table === "push_subscriptions") return this.subscriptions;
    if (table === "notification_deliveries") return this.deliveries;
    throw new Error(`unexpected table ${table}`);
  }
  setRows(table: string, rows: Row[]) {
    if (table === "push_subscriptions") this.subscriptions = rows;
    else if (table === "notification_deliveries") this.deliveries = rows as Delivery[];
    else throw new Error(`unexpected mutable table ${table}`);
  }
  from(table: string) {
    return new FakeQuery(this, table);
  }
  async rpc(_fn: string, args: Row) {
    const existing = this.deliveries.find(
      (delivery) =>
        delivery.user_id === args["p_user_id"] &&
        delivery.notification_type === args["p_notification_type"] &&
        delivery.local_date === args["p_local_date"],
    );
    const now = new Date(String(args["p_now"]));
    if (!existing) {
      const delivery: Delivery = {
        id: `delivery-${this.nextId++}`,
        user_id: String(args["p_user_id"]),
        notification_type: String(args["p_notification_type"]),
        local_date: String(args["p_local_date"]),
        status: "pending",
        attempt_count: 1,
        last_attempt_at: now.toISOString(),
        sent_at: null,
      };
      this.deliveries.push(delivery);
      return { data: [{ id: delivery.id, attempt_count: 1 }], error: null };
    }
    const staleAt = now.getTime() - Number(args["p_stale_after_seconds"]) * 1000;
    const reclaimable =
      existing.sent_at === null &&
      existing.attempt_count < Number(args["p_max_attempts"]) &&
      (existing.status === "failed" || existing.status === "pending") &&
      existing.last_attempt_at !== null &&
      new Date(existing.last_attempt_at).getTime() <= staleAt;
    if (!reclaimable) return { data: [], error: null };
    existing.status = "pending";
    existing.attempt_count += 1;
    existing.last_attempt_at = now.toISOString();
    return { data: [{ id: existing.id, attempt_count: existing.attempt_count }], error: null };
  }
}

function preference(userId = "user-001", overrides: Row = {}) {
  return {
    user_id: userId,
    daily_reminder_enabled: true,
    daily_reminder_time: "20:00:00",
    timezone: "America/Sao_Paulo",
    ...overrides,
  };
}

function subscription(userId = "user-001", suffix = "1") {
  return {
    user_id: userId,
    endpoint: `https://fcm.googleapis.com/fcm/send/${suffix}`,
    p256dh: `key-${suffix}`,
    auth: `auth-${suffix}`,
  };
}

function delivery(status: Delivery["status"], overrides: Partial<Delivery> = {}): Delivery {
  return {
    id: "delivery-existing",
    user_id: "user-001",
    notification_type: DAILY_REMINDER_TYPE,
    local_date: LOCAL_DATE,
    status,
    attempt_count: 1,
    last_attempt_at: NOW.toISOString(),
    sent_at: status === "sent" ? NOW.toISOString() : null,
    ...overrides,
  };
}

describe("daily reminder time decisions", () => {
  it("uses the user's timezone and configured minute", () => {
    expect(
      shouldSendDailyReminder({
        now: NOW,
        enabled: true,
        timezone: "America/Sao_Paulo",
        reminderTime: "20:00",
      }),
    ).toMatchObject({ due: true, localDate: LOCAL_DATE, localMinute: 1200 });
  });

  it.each([
    ["invalid timezone", "Not/A_Timezone", "20:00"],
    ["invalid time", "America/Sao_Paulo", "25:00"],
  ])("skips %s", (_label, timezone, reminderTime) => {
    expect(
      shouldSendDailyReminder({ now: NOW, enabled: true, timezone, reminderTime }),
    ).toMatchObject({ due: false });
  });
});

describe("daily reminder delivery", () => {
  it("is a no-op when no user is due", async () => {
    const db = new FakeNotificationClient();
    db.preferences = [preference("user-001", { daily_reminder_time: "19:00:00" })];
    const summary = await processDailyReminders({ client: db, now: NOW });
    expect(summary).toMatchObject({ processed: 1, due: 0, sent: 0, skipped: 1 });
    expect(db.deliveries).toHaveLength(0);
  });

  it("does not consume a delivery without a subscription", async () => {
    const db = new FakeNotificationClient();
    db.preferences = [preference()];
    const first = await processDailyReminders({ client: db, now: NOW });
    expect(first).toMatchObject({ due: 1, sent: 0, failed: 0, skipped: 1 });
    expect(db.deliveries).toHaveLength(0);

    db.subscriptions = [subscription()];
    const second = await processDailyReminders({
      client: db,
      now: NOW,
      sender: async () => ({ ok: true }),
    });
    expect(second.sent).toBe(1);
  });

  it("never re-sends an existing sent delivery", async () => {
    const db = new FakeNotificationClient();
    db.preferences = [preference()];
    db.subscriptions = [subscription()];
    db.deliveries = [delivery("sent")];
    let sends = 0;
    const summary = await processDailyReminders({
      client: db,
      now: NOW,
      sender: async () => {
        sends += 1;
        return { ok: true };
      },
    });
    expect(summary.duplicateSkipped).toBe(1);
    expect(sends).toBe(0);
  });

  it("retries one transient failure and then marks sent", async () => {
    const db = new FakeNotificationClient();
    db.preferences = [preference()];
    db.subscriptions = [subscription()];
    const first = await processDailyReminders({
      client: db,
      now: NOW,
      sender: async () => ({ ok: false, kind: "transient", message: "temporary" }),
    });
    expect(first.failed).toBe(1);
    expect(db.deliveries[0]).toMatchObject({ status: "failed", attempt_count: 1 });

    const immediate = await processDailyReminders({
      client: db,
      now: NOW,
      sender: async () => ({ ok: true }),
    });
    expect(immediate.duplicateSkipped).toBe(1);

    const retry = await processDailyReminders({
      client: db,
      now: new Date("2026-08-15T23:01:00.000Z"),
      sender: async () => ({ ok: true }),
    });
    expect(retry.sent).toBe(1);
    expect(db.deliveries[0]).toMatchObject({ status: "sent", attempt_count: 2 });
  });

  it("allows only one concurrent retry claim", async () => {
    const db = new FakeNotificationClient();
    db.preferences = [preference()];
    db.subscriptions = [subscription()];
    db.deliveries = [
      delivery("failed", {
        last_attempt_at: new Date(NOW.getTime() - 60_000).toISOString(),
      }),
    ];
    let sends = 0;
    const sender = async () => {
      sends += 1;
      await Promise.resolve();
      return { ok: true as const };
    };
    await Promise.all([
      processDailyReminders({ client: db, now: NOW, sender }),
      processDailyReminders({ client: db, now: NOW, sender }),
    ]);
    expect(sends).toBe(1);
  });

  it("does not retry after max attempts", async () => {
    const db = new FakeNotificationClient();
    db.preferences = [preference()];
    db.subscriptions = [subscription()];
    db.deliveries = [delivery("failed", { attempt_count: MAX_DELIVERY_ATTEMPTS })];
    let sends = 0;
    const summary = await processDailyReminders({
      client: db,
      now: NOW,
      sender: async () => {
        sends += 1;
        return { ok: true };
      },
    });
    expect(summary.duplicateSkipped).toBe(1);
    expect(sends).toBe(0);
  });

  it("recovers stale pending but not recent pending", async () => {
    const staleDb = new FakeNotificationClient();
    staleDb.preferences = [preference()];
    staleDb.subscriptions = [subscription()];
    staleDb.deliveries = [
      delivery("pending", {
        last_attempt_at: new Date(NOW.getTime() - (STALE_PENDING_SECONDS + 1) * 1000).toISOString(),
      }),
    ];
    const stale = await processDailyReminders({
      client: staleDb,
      now: NOW,
      sender: async () => ({ ok: true }),
    });
    expect(stale.sent).toBe(1);

    const recentDb = new FakeNotificationClient();
    recentDb.preferences = [preference()];
    recentDb.subscriptions = [subscription()];
    recentDb.deliveries = [delivery("pending")];
    const recent = await processDailyReminders({
      client: recentDb,
      now: NOW,
      sender: async () => ({ ok: true }),
    });
    expect(recent.duplicateSkipped).toBe(1);
  });

  it.each([404, 410])("removes expired subscription for HTTP %i", async (statusCode) => {
    expect(classifyPushError({ statusCode })).toBe("SUBSCRIPTION_GONE");
    const db = new FakeNotificationClient();
    db.preferences = [preference()];
    db.subscriptions = [subscription()];
    await processDailyReminders({
      client: db,
      now: NOW,
      sender: async () => ({
        ok: false,
        kind: "invalid-subscription",
        message: "expired",
      }),
    });
    expect(db.subscriptions).toHaveLength(0);
    expect(db.deliveries[0]).toMatchObject({ status: "failed", attempt_count: 2 });
  });

  it("continues after one subscription fails and marks sent after another succeeds", async () => {
    const db = new FakeNotificationClient();
    db.preferences = [preference()];
    db.subscriptions = [subscription("user-001", "1"), subscription("user-001", "2")];
    let sends = 0;
    const summary = await processDailyReminders({
      client: db,
      now: NOW,
      sender: async () => {
        sends += 1;
        if (sends === 1) throw new Error("network");
        return { ok: true };
      },
    });
    expect(sends).toBe(2);
    expect(summary.sent).toBe(1);
    expect(db.deliveries[0]?.status).toBe("sent");
  });

  it("paginates deterministically past 100 users up to maxUsers", async () => {
    const db = new FakeNotificationClient();
    db.preferences = Array.from({ length: 125 }, (_, index) =>
      preference(`user-${String(index).padStart(3, "0")}`),
    );
    db.subscriptions = db.preferences.map((row, index) =>
      subscription(String(row["user_id"]), String(index)),
    );
    const summary = await processDailyReminders({
      client: db,
      now: NOW,
      batchSize: 40,
      maxUsers: 120,
      sender: async () => ({ ok: true }),
    });
    expect(summary).toMatchObject({ processed: 120, sent: 120 });
    expect(db.deliveries).toHaveLength(120);
  });
});
