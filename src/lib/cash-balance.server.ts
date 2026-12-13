import type { AuthedClient } from "@/lib/finance.server";
import type { PaymentMethod } from "@/lib/payment-methods";

export type CashImpactInput = {
  kind: "income" | "expense";
  amount: number | string;
  paymentMethod?: PaymentMethod | null;
};

export type CashImpact = {
  cashDelta: number;
  expenseDelta: number;
};

export type CashBalanceSettings = {
  user_id: string;
  opening_balance: number | string;
  activated_at: string;
};

export type CashBalanceTransaction = CashImpactInput & { created_at: string };

export type CashSettlement = { amount: number | string; paid_at: string };

export type CashBalanceNotConfigured = { status: "NOT_CONFIGURED" };

export type CashBalanceReady = {
  status: "READY";
  openingBalance: number;
  transactionCashDelta: number;
  settlementCashDelta: number;
  balance: number;
};

export type CashBalanceResult = CashBalanceNotConfigured | CashBalanceReady;

export type CashActivationResult =
  | { status: "ACTIVATED"; settings: CashBalanceSettings }
  | { status: "ALREADY_ACTIVE"; settings: CashBalanceSettings };

export class PreCutoverCashMovementError extends Error {
  readonly code = "PRE_CUTOVER_CASH_MOVEMENT" as const;

  constructor() {
    super(
      "Essa movimentação é anterior ao início do acompanhamento de caixa. Para evitar alterar seu saldo duas vezes, registre uma data a partir da ativação.",
    );
    this.name = "PreCutoverCashMovementError";
  }
}

function moneyAmount(value: number | string): number {
  const amount = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Valor monetário inválido.");
  return Math.round(amount * 100) / 100;
}

function nonNegativeMoneyAmount(value: number | string): number {
  if (typeof value === "string" && value.trim() === "") {
    throw new Error("Valor monetário inválido.");
  }
  const amount = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Valor monetário inválido.");
  return Math.round(amount * 100) / 100;
}

function rounded(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Resolves expense semantics separately from cash semantics.
 * A missing payment method is retained as a legacy cash-like expense.
 */
export function resolveCashImpact(input: CashImpactInput): CashImpact {
  const amount = moneyAmount(input.amount);
  if (input.kind === "income") return { cashDelta: amount, expenseDelta: 0 };
  if (input.kind !== "expense") throw new Error("Tipo financeiro desconhecido.");

  switch (input.paymentMethod ?? "cash") {
    case "cash":
    case "pix":
    case "debit_card":
      return { cashDelta: -amount, expenseDelta: amount };
    case "credit_card":
      return { cashDelta: 0, expenseDelta: amount };
    default:
      throw new Error("Forma de pagamento desconhecida.");
  }
}

export function resolveSettlementCashImpact(amount: number | string): number {
  return -moneyAmount(amount);
}

export function localDateAtActivation(activatedAt: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(activatedAt));
}

export function assertPostCutoverCashDate(
  settings: CashBalanceSettings | null,
  input: CashImpactInput & { occurredAt: string },
): void {
  if (!settings) return;
  const impact = resolveCashImpact(input);
  if (impact.cashDelta !== 0 && input.occurredAt < localDateAtActivation(settings.activated_at)) {
    throw new PreCutoverCashMovementError();
  }
}

export async function getCashBalanceSettings(
  supabase: AuthedClient,
  userId: string,
): Promise<CashBalanceSettings | null> {
  const { data, error } = await supabase
    .from("cash_balance_settings")
    .select("user_id, opening_balance, activated_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return (data as CashBalanceSettings | null) ?? null;
}

export async function activateCashBalance(
  supabase: AuthedClient,
  userId: string,
  openingBalance: number,
  options: { now?: () => string } = {},
): Promise<CashActivationResult> {
  if (!Number.isFinite(openingBalance) || openingBalance < 0) {
    throw new Error("Informe um saldo disponível válido.");
  }
  const existing = await getCashBalanceSettings(supabase, userId);
  if (existing) return { status: "ALREADY_ACTIVE", settings: existing };
  const activatedAt = options.now?.() ?? new Date().toISOString();
  const { data, error } = await supabase
    .from("cash_balance_settings")
    .insert({
      user_id: userId,
      opening_balance: Math.round(openingBalance * 100) / 100,
      activated_at: activatedAt,
    })
    .select("user_id, opening_balance, activated_at")
    .maybeSingle();
  if (error) {
    if ((error as unknown as { code?: string }).code === "23505") {
      const concurrent = await getCashBalanceSettings(supabase, userId);
      if (concurrent) return { status: "ALREADY_ACTIVE", settings: concurrent };
    }
    throw error;
  }
  if (!data) throw new Error("Não foi possível ativar o acompanhamento de caixa.");
  return { status: "ACTIVATED", settings: data as CashBalanceSettings };
}

export async function assertPostCutoverCashMovement(
  supabase: AuthedClient,
  userId: string,
  input: CashImpactInput & { occurredAt: string },
): Promise<void> {
  assertPostCutoverCashDate(await getCashBalanceSettings(supabase, userId), input);
}

export function calculateCashBalance(
  settings: CashBalanceSettings | null,
  transactions: CashBalanceTransaction[],
  settlements: CashSettlement[],
): CashBalanceResult {
  if (!settings) return { status: "NOT_CONFIGURED" };
  const openingBalance = nonNegativeMoneyAmount(settings.opening_balance);
  const transactionCashDelta = transactions.reduce(
    (sum, row) => sum + resolveCashImpact(row).cashDelta,
    0,
  );
  const settlementCashDelta = settlements.reduce(
    (sum, row) => sum + resolveSettlementCashImpact(row.amount),
    0,
  );
  return {
    status: "READY",
    openingBalance,
    transactionCashDelta: rounded(transactionCashDelta),
    settlementCashDelta: rounded(settlementCashDelta),
    balance: rounded(openingBalance + transactionCashDelta + settlementCashDelta),
  };
}

const CASH_BALANCE_PAGE_SIZE = 1000;

async function fetchAllPostCutoverTransactions(
  supabase: AuthedClient,
  userId: string,
  activatedAt: string,
): Promise<CashBalanceTransaction[]> {
  const rows: CashBalanceTransaction[] = [];
  for (let offset = 0; ; offset += CASH_BALANCE_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("transactions")
      .select("kind, amount, payment_method, created_at")
      .eq("user_id", userId)
      .gte("created_at", activatedAt)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + CASH_BALANCE_PAGE_SIZE - 1);
    if (error) throw error;
    const page = data ?? [];
    for (const row of page) {
      rows.push({
        kind: row.kind as "income" | "expense",
        amount: row.amount,
        paymentMethod: row.payment_method as PaymentMethod | null,
        created_at: row.created_at,
      });
    }
    if (page.length < CASH_BALANCE_PAGE_SIZE) break;
  }
  return rows;
}

async function fetchAllPostCutoverSettlements(
  supabase: AuthedClient,
  userId: string,
  activatedAt: string,
): Promise<CashSettlement[]> {
  const rows: CashSettlement[] = [];
  for (let offset = 0; ; offset += CASH_BALANCE_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("card_settlements")
      .select("amount, paid_at")
      .eq("user_id", userId)
      .gte("paid_at", activatedAt)
      .order("paid_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + CASH_BALANCE_PAGE_SIZE - 1);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...(page as CashSettlement[]));
    if (page.length < CASH_BALANCE_PAGE_SIZE) break;
  }
  return rows;
}

export async function getCashBalance(
  supabase: AuthedClient,
  userId: string,
): Promise<CashBalanceResult> {
  const settings = await getCashBalanceSettings(supabase, userId);
  if (!settings) return { status: "NOT_CONFIGURED" };

  const [transactions, settlements] = await Promise.all([
    fetchAllPostCutoverTransactions(supabase, userId, settings.activated_at),
    fetchAllPostCutoverSettlements(supabase, userId, settings.activated_at),
  ]);
  return calculateCashBalance(settings, transactions, settlements);
}
