import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthedClient } from "@/lib/finance.server";
import { routeDeleteIntent } from "@/lib/financial-delete-intent.server";

// The fixtures represent 2026-08-18; at this instant, "ontem" is that civil date
// in the application's America/Sao_Paulo timezone, without a midnight boundary.
const REFERENCE_NOW = new Date("2026-08-19T12:00:00.000Z");

type Row = {
  id: string;
  user_id: string;
  kind: "expense";
  amount: number;
  category: string;
  description: string;
  occurred_at: string;
  created_at: string;
  commitment_id: null;
};

function row(id: string, amount: number, createdAt: string): Row {
  return {
    id,
    user_id: "user-1",
    kind: "expense",
    amount,
    category: "Mercado",
    description: "mercado",
    occurred_at: "2026-08-18",
    created_at: createdAt,
    commitment_id: null,
  };
}

function supabaseFor(rows: Row[]): AuthedClient {
  return {
    from() {
      let result = [...rows];
      const builder = {
        select() {
          return builder;
        },
        order() {
          return builder;
        },
        limit(value: number) {
          result = result.slice(0, value);
          return builder;
        },
        eq(column: keyof Row, value: unknown) {
          result = result.filter((item) => item[column] === value);
          return builder;
        },
        ilike(column: keyof Row, value: string) {
          const term = value.replace(/^%|%$/g, "").toLowerCase();
          result = result.filter((item) => String(item[column]).toLowerCase().includes(term));
          return builder;
        },
        then(resolve: (value: { data: Row[]; error: null }) => unknown) {
          return resolve({ data: result, error: null });
        },
      };
      return builder;
    },
  } as unknown as AuthedClient;
}

describe("destructive transaction target resolution", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(REFERENCE_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns ambiguity for two matching category/date candidates", async () => {
    const result = await routeDeleteIntent({
      text: "Apague o mercado de ontem",
      supabase: supabaseFor([
        row("t1", 31, "2026-08-18T10:00:00Z"),
        row("t2", 32, "2026-08-18T11:00:00Z"),
      ]),
      userId: "user-1",
    });

    expect(result).toMatchObject({ intent: "delete_transaction", action: "ambiguous" });
  });

  it("resolves an explicit amount to one candidate but still requires confirmation", async () => {
    const result = await routeDeleteIntent({
      text: "Apague o mercado de ontem de 31 reais",
      supabase: supabaseFor([
        row("t1", 31, "2026-08-18T10:00:00Z"),
        row("t2", 32, "2026-08-18T11:00:00Z"),
      ]),
      userId: "user-1",
    });

    expect(result).toMatchObject({
      intent: "delete_transaction",
      action: "confirm_required",
      data: { id: "t1" },
    });
  });

  it("allows explicit latest wording to select the newest candidate", async () => {
    const result = await routeDeleteIntent({
      text: "Apague meu último gasto",
      supabase: supabaseFor([
        row("t2", 32, "2026-08-18T11:00:00Z"),
        row("t1", 31, "2026-08-18T10:00:00Z"),
      ]),
      userId: "user-1",
    });

    expect(result).toMatchObject({
      intent: "delete_transaction",
      action: "confirm_required",
      data: { id: "t2" },
    });
  });

  it("requires confirmation for a single candidate", async () => {
    const result = await routeDeleteIntent({
      text: "Apague o mercado de ontem",
      supabase: supabaseFor([row("t1", 31, "2026-08-18T10:00:00Z")]),
      userId: "user-1",
    });

    expect(result).toMatchObject({
      intent: "delete_transaction",
      action: "confirm_required",
      data: { id: "t1" },
    });
  });

  it("returns not found when no candidate matches", async () => {
    const result = await routeDeleteIntent({
      text: "Apague o mercado de ontem",
      supabase: supabaseFor([]),
      userId: "user-1",
    });

    expect(result).toMatchObject({ intent: "delete_transaction", action: "not_found" });
  });
});

it("nunca apaga um lançamento por uma frase avulsa, mesmo com 'confirmo'", async () => {
  const db = supabaseFor([row("t1", 100, "2026-08-18T10:00:00Z")]);
  expect(
    await routeDeleteIntent({
      text: "Não confirmo, não apague meu último gasto",
      supabase: db,
      userId: "u",
    }),
  ).toMatchObject({ action: "cancelled" });
  expect(
    await routeDeleteIntent({
      text: "Confirmo, apague meu último gasto",
      supabase: db,
      userId: "u",
    }),
  ).toMatchObject({ action: "confirm_required" });
});
