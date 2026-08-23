import { describe, expect, it } from "vitest";
import {
  applyTransactionPatch,
  INSTALLMENT_AMOUNT_EDIT_UNSUPPORTED,
  type TransactionRow,
} from "@/lib/transaction-edit.server";

function transaction(overrides: Partial<TransactionRow> = {}): TransactionRow {
  return {
    id: "transaction-1",
    kind: "expense",
    amount: 255,
    category: "Outros",
    description: "TV",
    occurred_at: "2026-08-22",
    parceled: true,
    installment_number: 1,
    installment_total: 10,
    installment_total_amount: 2550,
    payment_method: "credit_card",
    card_id: "00000000-0000-0000-0000-000000000001",
    commitment_id: "commitment-1",
    billing_closing_date: "2026-09-20",
    billing_due_date: "2026-09-28",
    ...overrides,
  };
}

function mockSupabase(row: TransactionRow) {
  const updates: Array<Record<string, unknown>> = [];
  return {
    updates,
    supabase: {
      from(table: string) {
        let patch: Record<string, unknown> | null = null;
        const chain = {
          select: () => chain,
          eq: () => chain,
          update: (value: Record<string, unknown>) => {
            patch = value;
            updates.push(value);
            return chain;
          },
          maybeSingle: async () => ({
            data: table === "transactions" ? (patch ? { ...row, ...patch } : row) : null,
            error: null,
          }),
        };
        return chain;
      },
    } as never,
  };
}

describe("transaction installment edit integrity", () => {
  it("blocks an isolated amount edit on a materialized installment", async () => {
    const mock = mockSupabase(transaction());
    const result = await applyTransactionPatch(mock.supabase, "user-1", "transaction-1", {
      amount: 1500,
    });

    expect(result).toEqual({ ok: false, erro: INSTALLMENT_AMOUNT_EDIT_UNSUPPORTED });
    expect(mock.updates).toHaveLength(0);
  });

  it("keeps amount corrections available for simple transactions", async () => {
    const mock = mockSupabase(
      transaction({
        parceled: false,
        installment_number: null,
        installment_total: null,
        installment_total_amount: null,
        commitment_id: null,
        payment_method: "pix",
        card_id: null,
      }),
    );
    const result = await applyTransactionPatch(mock.supabase, "user-1", "transaction-1", {
      amount: 80,
    });

    expect(result).toMatchObject({ ok: true, alterados: ["amount"], depois: { amount: 80 } });
    expect(mock.updates).toEqual([{ amount: 80 }]);
  });
});
