import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreditCard } from "@/lib/credit-cards.server";
import {
  isAggregateCardPayableQuery,
  routeInvoiceIntent,
} from "@/lib/financial-invoice-intent.server";
import {
  aggregateProjectedInvoice,
  cardDueDateForMonth,
  cardsDueInNextDays,
  findCardsByDueDay,
  findCardsByReference,
  nextCardDate,
  projectedCardTotalForCurrentMonth,
  projectedInvoiceForCard,
  projectedInvoiceForNextRelevantDate,
} from "@/lib/projected-invoice.server";

const cardA: CreditCard = {
  id: "00000000-0000-0000-0000-000000000001",
  name: "Santander",
  active: true,
  closingDay: 20,
  dueDay: 28,
  createdAt: "",
  updatedAt: "",
};
const cardB: CreditCard = {
  id: "00000000-0000-0000-0000-000000000002",
  name: "Nubank",
  active: true,
  closingDay: 25,
  dueDay: 5,
  createdAt: "",
  updatedAt: "",
};
const cardInactive: CreditCard = {
  ...cardA,
  id: "00000000-0000-0000-0000-000000000003",
  name: "Antigo",
  active: false,
};

const transactionRows = [
  { amount: 11, card_id: cardA.id, billing_due_date: "2026-08-28" },
  { amount: 12, card_id: cardA.id, billing_due_date: "2026-08-28" },
  { amount: 13, card_id: cardA.id, billing_due_date: "2026-09-28" },
  { amount: 80, card_id: cardB.id, billing_due_date: "2026-08-05" },
  { amount: 50, card_id: cardB.id, billing_due_date: "2026-09-05" },
  { amount: 999, card_id: cardA.id, billing_due_date: null },
  { amount: 700, card_id: null, billing_due_date: "2026-08-28" },
];

function mockSupabase() {
  const writes: string[] = [];
  const cardRows = [cardA, cardB, cardInactive].map((card) => ({
    id: card.id,
    user_id: "user-1",
    name: card.name,
    active: card.active,
    closing_day: card.closingDay,
    due_day: card.dueDay,
    created_at: card.createdAt,
    updated_at: card.updatedAt,
  }));
  const supabase = {
    from(table: string) {
      const filters: Array<[string, string, unknown]> = [];
      const chain = {
        select() {
          return chain;
        },
        eq(column: string, value: unknown) {
          filters.push(["eq", column, value]);
          return chain;
        },
        not(column: string, operator: string, value: unknown) {
          filters.push([operator, column, value]);
          return chain;
        },
        gte(column: string, value: unknown) {
          filters.push(["gte", column, value]);
          return chain;
        },
        lte(column: string, value: unknown) {
          filters.push(["lte", column, value]);
          return chain;
        },
        range() {
          return chain;
        },
        order() {
          return chain;
        },
        then(resolve: (value: unknown) => unknown) {
          if (table === "credit_cards")
            return Promise.resolve(resolve({ data: cardRows, error: null }));
          const rows = transactionRows.filter((row) =>
            filters.every(([kind, column, value]) => {
              if (column === "user_id") return value === "user-1";
              if (column === "kind") return value === "expense";
              if (column === "payment_method") return value === "credit_card";
              const actual = row[column as keyof typeof row];
              if (kind === "eq") return actual === value;
              if (kind === "is") return value === null ? actual !== null : actual === null;
              if (kind === "gte") return String(actual) >= String(value);
              if (kind === "lte") return String(actual) <= String(value);
              return true;
            }),
          );
          return Promise.resolve(resolve({ data: rows, error: null }));
        },
        insert() {
          writes.push("insert");
          return chain;
        },
        update() {
          writes.push("update");
          return chain;
        },
        delete() {
          writes.push("delete");
          return chain;
        },
      };
      return chain;
    },
  };
  return { supabase: supabase as never, writes };
}

describe("projected invoice domain", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-17T12:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it.each([
    ["2026-08-17", 20, "2026-08-20"],
    ["2026-08-20", 20, "2026-08-20"],
    ["2026-08-21", 20, "2026-09-20"],
    ["2026-01-31", 31, "2026-01-31"],
    ["2026-02-01", 31, "2026-02-28"],
    ["2028-02-01", 31, "2028-02-29"],
    ["2026-12-31", 31, "2026-12-31"],
  ])("calculates next civil date %s/%s", (today, day, expected) => {
    expect(nextCardDate(today, day)).toBe(expected);
  });

  it("aggregates only the selected card and due date", () => {
    expect(aggregateProjectedInvoice(transactionRows, cardA.id, "2026-08-28")).toEqual({
      amount: 23,
      transactionCount: 2,
    });
  });

  it("resolves names, due days, and inactive cards for read-only queries", () => {
    expect(findCardsByReference("fatura do Santander", [cardA, cardB])).toEqual([cardA]);
    expect(findCardsByDueDay([cardA, cardB], 5)).toEqual([cardB]);
    expect(findCardsByReference("fatura do Antigo", [cardA, cardB, cardInactive])).toEqual([
      cardInactive,
    ]);
  });

  it("lists due cards in the next seven civil days including inactive obligations", () => {
    expect(cardsDueInNextDays([cardA, cardB, cardInactive], "2026-08-24")).toEqual([
      { card: cardA, dueDate: "2026-08-28" },
      { card: cardInactive, dueDate: "2026-08-28" },
    ]);
  });

  it("projects the next invoice without inferring a missing due day", async () => {
    const mock = mockSupabase();
    await expect(
      projectedInvoiceForCard(mock.supabase, "user-1", cardA, "2026-08-17"),
    ).resolves.toMatchObject({
      targetDueDate: "2026-08-28",
      amount: 23,
      transactionCount: 2,
      configured: true,
    });
    await expect(
      projectedInvoiceForCard(mock.supabase, "user-1", { ...cardA, dueDay: null }, "2026-08-17"),
    ).resolves.toMatchObject({ targetDueDate: null, amount: 0, configured: false });
  });

  it("skips a zero nominal due date when a later persisted invoice exists", async () => {
    const mock = mockSupabase();
    await expect(
      projectedInvoiceForNextRelevantDate(mock.supabase, "user-1", cardA, "2026-08-17"),
    ).resolves.toMatchObject({ targetDueDate: "2026-08-28", amount: 23 });
    expect(cardDueDateForMonth(2026, 9, 28)).toBe("2026-09-28");
  });

  it("sums persisted due dates for the current month across cards only", async () => {
    const mock = mockSupabase();
    await expect(
      projectedCardTotalForCurrentMonth(mock.supabase, "user-1", "2026-08-17"),
    ).resolves.toMatchObject({
      amount: 103,
      transactionCount: 3,
    });
  });

  it.each([
    "Quanto tenho de cartão para pagar este mês?",
    "Quanto eu tenho pra pagar nos cartões?",
    "Quanto vou pagar de cartão em setembro?",
    "Quanto estão minhas faturas este mês?",
  ])("recognizes aggregate payable query: %s", (text) => {
    expect(isAggregateCardPayableQuery(text)).toBe(true);
  });

  it.each([
    "Quanto vai vir minha fatura do Nubank?",
    "Quanto está a fatura do XP?",
    "Quanto tenho para pagar no Nubank este mês?",
    "Quanto está meu cartão?",
  ])("keeps individual/ambiguous query out of aggregate mode: %s", (text) => {
    expect(isAggregateCardPayableQuery(text)).toBe(false);
  });

  it("routes aggregate payable query without card clarification", async () => {
    const mock = mockSupabase();
    const aggregate = await routeInvoiceIntent({
      text: "Quanto tenho de cartão para pagar este mês?",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(aggregate).toMatchObject({ intent: "query_projected_card_total", action: "query" });
    expect(aggregate?.response).toMatch(/R\$\s*103,00/);
  });

  it("routes read-only card questions and preserves commitment context", async () => {
    const mock = mockSupabase();
    const closing = await routeInvoiceIntent({
      text: "Quando fecha meu Santander?",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(closing).toMatchObject({ intent: "query_card_closing", action: "query" });
    expect(closing?.response).toMatch(/fecha dia 20/i);
    const invoice = await routeInvoiceIntent({
      text: "Quanto vai vir minha fatura do Santander?",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(invoice).toMatchObject({ intent: "query_projected_invoice", action: "query" });
    expect(invoice?.response).toMatch(/R\$\s*23,00/);
    const september = await routeInvoiceIntent({
      text: "Quanto vai vir na fatura do Santander que vence em setembro?",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(september?.response).toMatch(/28\/09\/2026/);
    expect(september?.response).toMatch(/R\$\s*13,00/);
    const emptyMonth = await routeInvoiceIntent({
      text: "Quanto vai vir na fatura do Santander de outubro?",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(emptyMonth?.response).toMatch(/28\/10\/2026/);
    expect(emptyMonth?.response).toMatch(/não há compras registradas/i);
    expect(
      await routeInvoiceIntent({
        text: "Netflix vence dia 10",
        supabase: mock.supabase,
        userId: "user-1",
      }),
    ).toBeNull();
    expect(
      await routeInvoiceIntent({
        text: "Comprei 13 reais no cartão que vence dia 29",
        supabase: mock.supabase,
        userId: "user-1",
      }),
    ).toBeNull();
    expect(
      await routeInvoiceIntent({
        text: "A compra do carro foi no cartão XP",
        supabase: mock.supabase,
        userId: "user-1",
      }),
    ).toBeNull();
    expect(mock.writes).toEqual([]);
  });
});
