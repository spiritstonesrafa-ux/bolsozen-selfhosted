import { describe, expect, it, vi } from "vitest";
import {
  assertPostCutoverCashDate,
  calculateCashBalance,
  getCashBalance,
  localDateAtActivation,
  PreCutoverCashMovementError,
  resolveCashImpact,
  resolveSettlementCashImpact,
} from "@/lib/cash-balance.server";

const settings = {
  user_id: "user-1",
  opening_balance: 1000,
  activated_at: "2026-08-17T20:00:00.000Z",
};

describe("cash impact domain", () => {
  it.each([
    [{ kind: "income", amount: 100 }, 100, 0],
    [{ kind: "expense", amount: 25, paymentMethod: "cash" }, -25, 25],
    [{ kind: "expense", amount: 25, paymentMethod: "pix" }, -25, 25],
    [{ kind: "expense", amount: 25, paymentMethod: "debit_card" }, -25, 25],
    [{ kind: "expense", amount: 25, paymentMethod: "credit_card" }, 0, 25],
    [{ kind: "expense", amount: 25 }, -25, 25],
  ] as const)("resolves %j", (input, cashDelta, expenseDelta) => {
    expect(resolveCashImpact(input)).toEqual({ cashDelta, expenseDelta });
  });

  it("resolves settlement as a cash outflow only", () => {
    expect(resolveSettlementCashImpact(100)).toBe(-100);
  });

  it("rejects unknown kind and invalid amounts", () => {
    expect(() => resolveCashImpact({ kind: "refund" as never, amount: 1 })).toThrow();
    expect(() => resolveCashImpact({ kind: "income", amount: 0 })).toThrow();
    expect(() => resolveCashImpact({ kind: "expense", amount: 0 })).toThrow();
    expect(() => resolveCashImpact({ kind: "expense", amount: "NaN" })).toThrow();
    expect(() => resolveSettlementCashImpact(0)).toThrow();
    expect(() => resolveSettlementCashImpact(-1)).toThrow();
  });
});

describe("post-cutover cash balance", () => {
  it("uses the São Paulo civil activation date and permits the same day", () => {
    expect(localDateAtActivation("2026-08-17T02:00:00.000Z")).toBe("2026-08-16");
    expect(() =>
      assertPostCutoverCashDate(settings, {
        kind: "expense",
        amount: 10,
        paymentMethod: "pix",
        occurredAt: "2026-08-17",
      }),
    ).not.toThrow();
  });

  it("blocks pre-cutover cash movements but allows retroactive credit purchases", () => {
    expect(() =>
      assertPostCutoverCashDate(settings, {
        kind: "expense",
        amount: 10,
        paymentMethod: "cash",
        occurredAt: "2026-08-16",
      }),
    ).toThrow(PreCutoverCashMovementError);
    expect(() =>
      assertPostCutoverCashDate(settings, {
        kind: "expense",
        amount: 10,
        paymentMethod: "credit_card",
        occurredAt: "2026-08-16",
      }),
    ).not.toThrow();
  });

  it("returns NOT_CONFIGURED without an anchor", () => {
    expect(calculateCashBalance(null, [], [])).toEqual({ status: "NOT_CONFIGURED" });
  });

  it("adds income and subtracts cash-like expenses", () => {
    expect(
      calculateCashBalance(
        settings,
        [
          { kind: "income", amount: 100, created_at: settings.activated_at },
          { kind: "expense", amount: 100, paymentMethod: "pix", created_at: settings.activated_at },
        ],
        [],
      ),
    ).toMatchObject({ balance: 1000, transactionCashDelta: 0 });
  });

  it("does not reduce cash for a credit purchase", () => {
    expect(
      calculateCashBalance(
        settings,
        [
          {
            kind: "expense",
            amount: 100,
            paymentMethod: "credit_card",
            created_at: settings.activated_at,
          },
        ],
        [],
      ),
    ).toMatchObject({ balance: 1000, transactionCashDelta: 0 });
  });

  it("subtracts settlement without adding an expense", () => {
    const result = calculateCashBalance(
      settings,
      [
        {
          kind: "expense",
          amount: 100,
          paymentMethod: "credit_card",
          created_at: settings.activated_at,
        },
      ],
      [{ amount: 100, paid_at: settings.activated_at }],
    );
    expect(result).toMatchObject({ balance: 900, settlementCashDelta: -100 });
    expect(
      resolveCashImpact({ kind: "expense", amount: 100, paymentMethod: "credit_card" })
        .expenseDelta,
    ).toBe(100);
  });

  it("reconciles available balance without double-counting credit purchases", () => {
    const result = calculateCashBalance(
      { ...settings, opening_balance: 100 },
      [
        { kind: "income", amount: 1000, paymentMethod: null, created_at: settings.activated_at },
        { kind: "expense", amount: 100, paymentMethod: "pix", created_at: settings.activated_at },
        {
          kind: "expense",
          amount: 300,
          paymentMethod: "credit_card",
          created_at: settings.activated_at,
        },
      ],
      [{ amount: 120, paid_at: settings.activated_at }],
    );

    expect(result).toMatchObject({
      balance: 880,
      transactionCashDelta: 900,
      settlementCashDelta: -120,
    });
  });

  it("excludes pre-cutover rows at the query contract boundary", () => {
    const postCutover = [
      { kind: "income" as const, amount: 100, created_at: settings.activated_at },
    ];
    expect(calculateCashBalance(settings, postCutover, [])).toMatchObject({ balance: 1100 });
  });

  it("keeps settlement separate from invoice and card budget dimensions", () => {
    expect(resolveSettlementCashImpact(100)).toBe(-100);
    expect(
      resolveCashImpact({ kind: "expense", amount: 100, paymentMethod: "credit_card" }),
    ).toEqual({
      cashDelta: 0,
      expenseDelta: 100,
    });
  });
});

describe("initial balance zero contract", () => {
  const zeroSettings = { ...settings, opening_balance: 0 };

  it("accepts an explicit zero opening balance", () => {
    expect(calculateCashBalance(zeroSettings, [], [])).toMatchObject({
      status: "READY",
      openingBalance: 0,
      balance: 0,
    });
  });

  it("adds income to a zero opening balance", () => {
    expect(
      calculateCashBalance(
        zeroSettings,
        [{ kind: "income", amount: 100, created_at: settings.activated_at }],
        [],
      ),
    ).toMatchObject({ balance: 100 });
  });

  it("subtracts cash expenses from a zero opening balance", () => {
    expect(
      calculateCashBalance(
        zeroSettings,
        [
          { kind: "income", amount: 100, created_at: settings.activated_at },
          { kind: "expense", amount: 40, paymentMethod: "pix", created_at: settings.activated_at },
        ],
        [],
      ),
    ).toMatchObject({ balance: 60 });
  });

  it("does not reduce zero opening cash for a credit purchase", () => {
    expect(
      calculateCashBalance(
        zeroSettings,
        [
          { kind: "income", amount: 100, created_at: settings.activated_at },
          {
            kind: "expense",
            amount: 50,
            paymentMethod: "credit_card",
            created_at: settings.activated_at,
          },
        ],
        [],
      ),
    ).toMatchObject({ balance: 100 });
  });

  it("subtracts a settlement from zero opening cash once", () => {
    expect(
      calculateCashBalance(
        zeroSettings,
        [{ kind: "income", amount: 100, created_at: settings.activated_at }],
        [{ amount: 30, paid_at: settings.activated_at }],
      ),
    ).toMatchObject({ balance: 70, settlementCashDelta: -30 });
  });

  it.each([
    [-1, 0],
    [Number.NaN, 0],
    [Number.POSITIVE_INFINITY, 0],
  ])("rejects invalid opening balance %j", (openingBalance) => {
    expect(() =>
      calculateCashBalance({ ...settings, opening_balance: openingBalance }, [], []),
    ).toThrow("Valor monetário inválido.");
  });

  it("rejects an empty opening balance instead of converting it to zero", () => {
    expect(() => calculateCashBalance({ ...settings, opening_balance: "" }, [], [])).toThrow(
      "Valor monetário inválido.",
    );
  });

  it("keeps missing settings distinct from an explicit zero", () => {
    expect(calculateCashBalance(null, [], [])).toEqual({ status: "NOT_CONFIGURED" });
    expect(calculateCashBalance(zeroSettings, [], [])).not.toEqual({ status: "NOT_CONFIGURED" });
  });

  it.each([100, 1000])(
    "paginates post-cutover transactions and settlements with cap %i",
    async (cap) => {
      const allTransactions = Array.from({ length: 1205 }, (_, i) => ({
        id: `tx-${i}`,
        kind: "income",
        amount: 1,
        payment_method: "pix",
        created_at: settings.activated_at,
      }));
      const allSettlements = Array.from({ length: 1005 }, (_, i) => ({
        id: `st-${i}`,
        amount: 0.5,
        paid_at: settings.activated_at,
      }));
      const client = {
        from(table: string) {
          let rangeStart = 0;
          let rangeEnd = 999;
          const chain: Record<string, (...args: never[]) => unknown> = {
            select: () => chain,
            eq: () => chain,
            gte: () => chain,
            lte: () => chain,
            order: () => chain,
            range: (from: number, to: number) => {
              rangeStart = from;
              rangeEnd = to;
              return chain;
            },
            maybeSingle: () => Promise.resolve({ data: settings, error: null }),
            then: (resolve: (value: unknown) => unknown) => {
              const source = table === "transactions" ? allTransactions : allSettlements;
              return Promise.resolve({
                data: source.slice(rangeStart, Math.min(rangeEnd + 1, rangeStart + cap)),
                count: source.length,
                error: null,
              }).then(resolve);
            },
          };
          return chain;
        },
      } as never;

      const result = await getCashBalance(client, "user-1");
      expect(result).toEqual({
        status: "READY",
        openingBalance: 1000,
        transactionCashDelta: 1205,
        settlementCashDelta: -502.5,
        balance: 1702.5,
      });
    },
  );
});

it("aplica receitas e despesas futuras apenas na virada do dia em São Paulo", async () => {
  const rows = [
    { kind: "expense", payment_method: "pix", amount: 50, occurred_at: "2026-12-25" },
    { kind: "income", payment_method: null, amount: 80, occurred_at: "2026-12-26" },
    { kind: "expense", payment_method: "credit_card", amount: 500, occurred_at: "2026-12-25" },
  ];
  const db = {
    from(table: string) {
      let through = "";
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        gte: (field: string, time: string) => {
          expect(time).toEqual(settings.activated_at);
          expect(field).toBe(table === "transactions" ? "created_at" : "paid_at");
          return chain;
        },
        lte: (field: string, day: string) => {
          expect(field).toBe("occurred_at");
          through = day;
          return chain;
        },
        maybeSingle: async () => ({ data: { ...settings, opening_balance: 100 }, error: null }),
        range: async () => ({
          data: table === "transactions" ? rows.filter((r) => r.occurred_at <= through) : [],
          error: null,
        }),
      };
      return chain;
    },
  } as never;
  vi.useFakeTimers();
  try {
    for (const [when, balance] of [
      ["2026-12-25T02:59:59Z", 100],
      ["2026-12-25T03:00:00Z", 50],
      ["2026-12-26T03:00:00Z", 130],
    ] as const) {
      vi.setSystemTime(new Date(when));
      expect(await getCashBalance(db, "user-1")).toMatchObject({ balance });
    }
  } finally {
    vi.useRealTimers();
  }
});
