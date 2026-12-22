import { describe, expect, it } from "vitest";
import {
  advanceDate,
  chargeCommitment,
  createInstallmentPurchase,
  installmentAmountFor,
  periodKeyFor,
  validateCommitmentPayment,
  type CommitmentRow,
} from "@/lib/commitments.server";

const cardId = "00000000-0000-0000-0000-000000000001";
const commitmentId = "00000000-0000-0000-0000-000000000002";

function row(overrides: Partial<CommitmentRow> = {}): CommitmentRow {
  return {
    id: commitmentId,
    commitment_type: "installment",
    transaction_kind: "expense",
    description: "Notebook",
    category: "Outros",
    amount: 200,
    frequency: "monthly",
    due_day: 10,
    installment_total: 6,
    installment_current: 1,
    installment_total_amount: 1200,
    first_charge_at: "2026-08-17",
    next_charge_at: "2026-08-17",
    last_charge_at: null,
    active: true,
    auto_generate: true,
    payment_method: "credit_card",
    card_id: cardId,
    ...overrides,
  };
}

function memorySupabase(options: { closingDay?: number | null; dueDay?: number | null } = {}) {
  let cardCycle = {
    closingDay: options.closingDay === undefined ? 20 : options.closingDay,
    dueDay: options.dueDay === undefined ? 28 : options.dueDay,
  };
  const transactions: Array<Record<string, unknown>> = [];
  const commitments: Array<Record<string, unknown>> = [];
  const deletedTransactionIds: string[] = [];
  let transactionSequence = 0;
  let commitmentSequence = 0;
  let failCommitmentUpdate = false;
  let failTransactionInsert = false;

  const supabase = {
    async rpc(
      _name: string,
      {
        p_request: r,
      }: {
        p_request: {
          transaction?: Record<string, unknown>;
          expected?: CommitmentRow;
          purchase?: Record<string, unknown>;
          advance: Record<string, unknown>;
        };
      },
    ) {
      const id = r.expected?.id ?? "commitment-" + ++commitmentSequence;
      const prev = transactions.find(
        (t) => t["commitment_id"] === id && t["period_key"] === r.transaction?.["period_key"],
      );
      if (prev) return { data: { id, replayed: true, tx: prev["id"] }, error: null };
      if (failTransactionInsert || failCommitmentUpdate)
        return {
          data: null,
          error: new Error(
            failTransactionInsert ? "TRANSACTION_INSERT_FAILED" : "COMMITMENT_UPDATE_FAILED",
          ),
        };
      if (r.purchase) commitments.push({ ...r.purchase, id, ...r.advance });
      const tx = "transaction-" + ++transactionSequence;
      if (r.transaction) transactions.push({ ...r.transaction, commitment_id: id, id: tx });
      return {
        data: { id, tx, replayed: false, current: r.advance?.["installment_current"] },
        error: null,
      };
    },
    from(table: string) {
      let operation: "select" | "insert" | "update" | "delete" = "select";
      let payload: Record<string, unknown> | null = null;
      const filters = new Map<string, unknown>();
      const chain = {
        select() {
          if (operation === "select") operation = "select";
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        or() {
          return chain;
        },
        insert(value: Record<string, unknown>) {
          operation = "insert";
          payload = value;
          return chain;
        },
        update(value: Record<string, unknown>) {
          operation = "update";
          payload = value;
          return chain;
        },
        delete() {
          operation = "delete";
          return chain;
        },
        eq(column: string, value: unknown) {
          filters.set(column, value);
          return chain;
        },
        maybeSingle: async () => {
          if (table === "credit_cards") {
            return {
              data: {
                id: cardId,
                user_id: "user-1",
                name: "CARD_A",
                active: true,
                closing_day: cardCycle.closingDay,
                due_day: cardCycle.dueDay,
                created_at: "",
                updated_at: "",
              },
              error: null,
            };
          }
          if (table === "transactions" && operation === "select") {
            const found = transactions.find(
              (item) =>
                item["commitment_id"] === filters.get("commitment_id") &&
                item["period_key"] === filters.get("period_key"),
            );
            return { data: found ? { id: found["id"] } : null, error: null };
          }
          if (table === "transactions" && operation === "insert") {
            if (failTransactionInsert) {
              return { data: null, error: new Error("TRANSACTION_INSERT_FAILED") };
            }
            transactionSequence += 1;
            const created = { id: `transaction-${transactionSequence}`, ...payload };
            transactions.push(created);
            return { data: { id: created["id"] }, error: null };
          }
          if (table === "commitments" && operation === "insert") {
            commitmentSequence += 1;
            const created = {
              id: `commitment-${commitmentSequence}`,
              active: true,
              auto_generate: true,
              last_charge_at: null,
              ...payload,
            };
            commitments.push(created);
            return { data: created, error: null };
          }
          if (table === "commitments" && operation === "select") {
            const found = commitments.find((item) => item["id"] === filters.get("id"));
            return { data: found ?? null, error: null };
          }
          if (table === "commitments" && operation === "update") {
            const found = commitments.find((item) => item["id"] === filters.get("id"));
            if (found) Object.assign(found, payload);
            return { data: found ?? null, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve: (value: unknown) => unknown) {
          if (table === "commitments" && operation === "update" && failCommitmentUpdate) {
            return Promise.resolve(
              resolve({ data: null, error: new Error("COMMITMENT_UPDATE_FAILED") }),
            );
          }
          if (table === "transactions" && operation === "delete") {
            const id = filters.get("id");
            const index = transactions.findIndex((item) => item["id"] === id);
            if (index >= 0) transactions.splice(index, 1);
            if (typeof id === "string") deletedTransactionIds.push(id);
          }
          if (table === "commitments" && operation === "delete") {
            const id = filters.get("id");
            const index = commitments.findIndex((item) => item["id"] === id);
            if (index >= 0) commitments.splice(index, 1);
          }
          if (table === "commitments" && operation === "update") {
            const found = commitments.find((item) => item["id"] === filters.get("id"));
            if (found) Object.assign(found, payload);
          }
          if (table === "commitments" && operation === "select") {
            return Promise.resolve(resolve({ data: commitments, error: null }));
          }
          return Promise.resolve(resolve({ data: [], error: null }));
        },
      };
      return chain;
    },
  };

  return {
    supabase: supabase as never,
    transactions,
    commitments,
    deletedTransactionIds,
    setCycle: (closingDay: number | null, dueDay: number | null) => {
      cardCycle = { closingDay, dueDay };
    },
    failCommitmentUpdate: () => {
      failCommitmentUpdate = true;
    },
    failTransactionInsert: () => {
      failTransactionInsert = true;
    },
  };
}

describe("commitment payment extension", () => {
  it("keeps legacy commitments compatible", () => {
    expect(
      validateCommitmentPayment({ kind: "expense", paymentMethod: null, cardId: null }),
    ).toMatchObject({ paymentMethod: null, cardId: null });
  });

  it("requires a card for a credit commitment", () => {
    expect(() =>
      validateCommitmentPayment({ kind: "expense", paymentMethod: "credit_card", cardId: null }),
    ).toThrow();
  });
});

describe("commitment billing materialization", () => {
  it.each([
    [500, 3, [166.67, 166.67, 166.66]],
    [1200, 6, [200, 200, 200, 200, 200, 200]],
    [10, 3, [3.33, 3.33, 3.34]],
    [1, 3, [0.33, 0.33, 0.34]],
  ])("splits %s/%s into exact cents", (total, installments, expected) => {
    const amounts = expected.map((_, index) =>
      installmentAmountFor(
        row({
          amount: Number(total) / Number(installments),
          installment_total: Number(installments),
          installment_total_amount: Number(total),
        }),
        index + 1,
      ),
    );
    expect(amounts).toEqual(expected);
    expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(Number(total));
  });

  it("creates the commitment and materializes p1 immediately", async () => {
    const mock = memorySupabase();
    const input = {
      tipo: "installment" as const,
      descricao: "Ventilador XP",
      categoria: "Outros" as const,
      valor: 166.67,
      natureza: "expense" as const,
      primeira_cobranca: "2026-08-17",
      proxima_cobranca: "2026-08-17",
      total_parcelas: 3,
      parcela_atual: 1,
      valor_total: 500,
      gerar_automaticamente: true,
      payment_method: "credit_card" as const,
      card_id: cardId,
    };
    const result = await createInstallmentPurchase(mock.supabase, "user-1", input);

    expect(result).toMatchObject({
      ok: true,
      parcela_materializada: true,
      parcela_atual: 2,
      total_parcelas: 3,
    });
    expect(mock.commitments).toHaveLength(1);
    expect(mock.transactions).toHaveLength(1);
    expect(mock.transactions[0]).toMatchObject({
      amount: 166.67,
      installment_number: 1,
      installment_total: 3,
      installment_total_amount: 500,
      period_key: "p1",
      payment_method: "credit_card",
    });
  });

  it("compensates a newly created commitment when p1 materialization fails", async () => {
    const mock = memorySupabase();
    mock.failTransactionInsert();
    const result = await createInstallmentPurchase(mock.supabase, "user-1", {
      tipo: "installment",
      descricao: "Compra com falha",
      categoria: "Outros",
      valor: 166.67,
      natureza: "expense",
      primeira_cobranca: "2026-08-17",
      proxima_cobranca: "2026-08-17",
      total_parcelas: 3,
      parcela_atual: 1,
      valor_total: 500,
      gerar_automaticamente: true,
      payment_method: "credit_card",
      card_id: cardId,
    });

    expect(result).toMatchObject({ ok: false, erro: "TRANSACTION_INSERT_FAILED" });
    expect(mock.commitments).toHaveLength(0);
    expect(mock.transactions).toHaveLength(0);
  });

  it("uses installment amount, commitment due date, and card cycle independently", async () => {
    const mock = memorySupabase();
    const result = await chargeCommitment(mock.supabase, "user-1", row(), "2026-08-17");

    expect(result).toMatchObject({
      valor: 200,
      parcela_registrada: 1,
      proxima_cobranca: "2026-09-10",
    });
    expect(mock.transactions).toHaveLength(1);
    expect(mock.transactions[0]).toMatchObject({
      amount: 200,
      installment_total_amount: 1200,
      occurred_at: "2026-08-17",
      period_key: "p1",
      billing_closing_date: "2026-08-20",
      billing_due_date: "2026-08-28",
    });
  });

  it("uses a new snapshot for the next installment after a cycle change", async () => {
    const mock = memorySupabase();
    const first = await chargeCommitment(mock.supabase, "user-1", row(), "2026-08-17");
    mock.setCycle(18, 25);
    const second = await chargeCommitment(
      mock.supabase,
      "user-1",
      row({ installment_current: 2, next_charge_at: "2026-09-10" }),
      "2026-09-10",
    );

    expect(first).toMatchObject({ parcela_registrada: 1 });
    expect(second).toMatchObject({ parcela_registrada: 2 });
    expect(mock.transactions).toHaveLength(2);
    expect(mock.transactions[0]).toMatchObject({
      billing_closing_date: "2026-08-20",
      billing_due_date: "2026-08-28",
    });
    expect(mock.transactions[1]).toMatchObject({
      billing_closing_date: "2026-09-18",
      billing_due_date: "2026-09-25",
      period_key: "p2",
    });
  });

  it("moves a materialized installment after closing to the next billing cycle", async () => {
    const mock = memorySupabase();
    await chargeCommitment(
      mock.supabase,
      "user-1",
      row({ next_charge_at: "2026-08-21" }),
      "2026-08-21",
    );

    expect(mock.transactions[0]).toMatchObject({
      amount: 200,
      occurred_at: "2026-08-21",
      billing_closing_date: "2026-09-20",
      billing_due_date: "2026-09-28",
    });
  });

  it("leaves a historical installment stable when the cycle is cleared", async () => {
    const mock = memorySupabase();
    await chargeCommitment(mock.supabase, "user-1", row(), "2026-08-17");
    mock.setCycle(null, null);
    await chargeCommitment(
      mock.supabase,
      "user-1",
      row({ installment_current: 2, next_charge_at: "2026-09-10" }),
      "2026-09-10",
    );

    expect(mock.transactions[0]).toMatchObject({
      billing_closing_date: "2026-08-20",
      billing_due_date: "2026-08-28",
    });
    expect(mock.transactions[1]).toMatchObject({
      billing_closing_date: null,
      billing_due_date: null,
    });
  });

  it("keeps partial cycles safe without blocking the card commitment", async () => {
    const mock = memorySupabase({ closingDay: null, dueDay: 28 });
    const result = await chargeCommitment(mock.supabase, "user-1", row(), "2026-08-17");
    expect(result.ok).toBe(true);
    expect(mock.transactions[0]).toMatchObject({
      payment_method: "credit_card",
      card_id: cardId,
      billing_closing_date: null,
      billing_due_date: null,
    });
  });

  it("is idempotent by commitment and period key", async () => {
    const mock = memorySupabase();
    const first = await chargeCommitment(mock.supabase, "user-1", row(), "2026-08-17");
    const duplicate = await chargeCommitment(mock.supabase, "user-1", row(), "2026-08-17");
    expect(first).toMatchObject({ ok: true, duplicado: false });
    expect(duplicate).toMatchObject({ ok: true, duplicado: true, transacao_id: "transaction-1" });
    expect(mock.transactions).toHaveLength(1);
  });

  it("does not need a compensating delete when atomic advancement fails", async () => {
    const mock = memorySupabase();
    mock.failCommitmentUpdate();
    const result = await chargeCommitment(mock.supabase, "user-1", row(), "2026-08-17");
    expect(result).toMatchObject({ ok: false, erro: "COMMITMENT_UPDATE_FAILED" });
    expect(mock.transactions).toHaveLength(0);
    expect(mock.deletedTransactionIds).toEqual([]);
  });

  it("keeps civil date rollover and clamping deterministic", () => {
    expect(advanceDate("2026-12-31", "monthly", 31)).toBe("2027-01-31");
    expect(advanceDate("2027-01-31", "monthly", 31)).toBe("2027-02-28");
    expect(advanceDate("2028-01-31", "monthly", 31)).toBe("2028-02-29");
    expect(advanceDate("2026-11-30", "monthly", 31)).toBe("2026-12-31");
  });

  it("uses installment period keys and preserves card identity by id", () => {
    expect(periodKeyFor(row({ installment_current: 1 }), "2026-08-17")).toBe("p1");
    expect(periodKeyFor(row({ installment_current: 2 }), "2026-09-10")).toBe("p2");
  });
});
