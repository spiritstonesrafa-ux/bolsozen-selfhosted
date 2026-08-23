import type { AuthedClient } from "@/lib/finance.server";
import { z } from "zod";

export type CreditCard = {
  id: string;
  name: string;
  active: boolean;
  closingDay: number | null;
  dueDay: number | null;
  createdAt: string;
  updatedAt: string;
};

type CreditCardRow = {
  id: string;
  user_id: string;
  name: string;
  active: boolean;
  closing_day: number | null;
  due_day: number | null;
  created_at: string;
  updated_at: string;
};

type Query<Row = CreditCardRow> = {
  eq(column: string, value: string): Query<Row>;
  order(column: string, options: { ascending: boolean }): Query<Row>;
  select(columns: string): Query<Row>;
  maybeSingle(): Promise<{ data: Row | null; error: Error | null }>;
  then<TResult1 = { data: Row[] | null; error: Error | null }, TResult2 = never>(
    onfulfilled?:
      | ((value: { data: Row[] | null; error: Error | null }) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2>;
};

type CardsClient = {
  from(table: "credit_cards"): {
    select(columns: string): Query;
    insert(values: Record<string, unknown>): Query;
    update(values: Record<string, unknown>): Query;
  };
  from(table: "commitments"): {
    select(columns: string): Query<{ id: string }>;
  };
};

function cardsClient(supabase: AuthedClient): CardsClient {
  return supabase as unknown as CardsClient;
}

export const creditCardNameSchema = z.string().trim().min(1).max(60);
const creditCardIdSchema = z.string().uuid();

export class CreditCardDomainError extends Error {
  constructor(
    public readonly code: "CARD_NOT_FOUND" | "CARD_INACTIVE" | "CARD_NAME_DUPLICATE",
    message: string,
  ) {
    super(message);
    this.name = "CreditCardDomainError";
  }
}

function toCard(row: CreditCardRow): CreditCard {
  return {
    id: row.id,
    name: row.name,
    active: row.active,
    closingDay: row.closing_day,
    dueDay: row.due_day,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const cardCycleDaySchema = z.number().int().min(1).max(31).nullable();
export const cardCyclePatchSchema = z.object({
  closingDay: cardCycleDaySchema.optional(),
  dueDay: cardCycleDaySchema.optional(),
});

const CARD_SELECT = "id, user_id, name, active, closing_day, due_day, created_at, updated_at";

function normalizeName(name: string): string {
  return creditCardNameSchema.parse(name);
}

function isDuplicateError(error: Error | null): boolean {
  return Boolean(error && (error as Error & { code?: string }).code === "23505");
}

export async function listCreditCards(
  supabase: AuthedClient,
  options: { includeInactive?: boolean } = {},
): Promise<CreditCard[]> {
  let query = cardsClient(supabase)
    .from("credit_cards")
    .select(CARD_SELECT)
    .order("active", { ascending: false })
    .order("name", { ascending: true });
  if (options.includeInactive !== true) query = query.eq("active", "true");
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map(toCard);
}

export async function getOwnedCreditCard(
  supabase: AuthedClient,
  userId: string,
  cardId: string,
  options: { requireActive?: boolean } = {},
): Promise<CreditCard> {
  creditCardIdSchema.parse(cardId);
  const { data, error } = await cardsClient(supabase)
    .from("credit_cards")
    .select(CARD_SELECT)
    .eq("id", cardId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new CreditCardDomainError("CARD_NOT_FOUND", "Cartão não encontrado.");
  if (options.requireActive !== false && !data.active) {
    throw new CreditCardDomainError("CARD_INACTIVE", "Este cartão está desativado.");
  }
  return toCard(data);
}

export const assertActiveOwnedCreditCard = getOwnedCreditCard;

export async function createCreditCard(
  supabase: AuthedClient,
  userId: string,
  input: {
    name: string;
    closingDay?: number | null | undefined;
    dueDay?: number | null | undefined;
  },
): Promise<CreditCard> {
  const name = normalizeName(input.name);
  const cycle = cardCyclePatchSchema.parse({
    closingDay: input.closingDay,
    dueDay: input.dueDay,
  });
  const { data, error } = await cardsClient(supabase)
    .from("credit_cards")
    .insert({
      user_id: userId,
      name,
      closing_day: cycle.closingDay ?? null,
      due_day: cycle.dueDay ?? null,
    })
    .select(CARD_SELECT)
    .maybeSingle();
  if (isDuplicateError(error)) {
    throw new CreditCardDomainError(
      "CARD_NAME_DUPLICATE",
      "Você já possui um cartão com esse nome.",
    );
  }
  if (error || !data) throw error ?? new Error("Não foi possível criar o cartão.");
  return toCard(data);
}

export async function renameCreditCard(
  supabase: AuthedClient,
  userId: string,
  cardId: string,
  input: { name: string },
): Promise<CreditCard> {
  creditCardIdSchema.parse(cardId);
  const name = normalizeName(input.name);
  const { data, error } = await cardsClient(supabase)
    .from("credit_cards")
    .update({ name, updated_at: new Date().toISOString() })
    .eq("id", cardId)
    .eq("user_id", userId)
    .select(CARD_SELECT)
    .maybeSingle();
  if (isDuplicateError(error)) {
    throw new CreditCardDomainError(
      "CARD_NAME_DUPLICATE",
      "Você já possui um cartão com esse nome.",
    );
  }
  if (error) throw error;
  if (!data) throw new CreditCardDomainError("CARD_NOT_FOUND", "Cartão não encontrado.");
  return toCard(data);
}

export async function updateCreditCardCycle(
  supabase: AuthedClient,
  userId: string,
  cardId: string,
  input: { closingDay?: number | null | undefined; dueDay?: number | null | undefined },
): Promise<CreditCard> {
  creditCardIdSchema.parse(cardId);
  const cycle = cardCyclePatchSchema.parse(input);
  const { data, error } = await cardsClient(supabase)
    .from("credit_cards")
    .update({
      ...(cycle.closingDay !== undefined ? { closing_day: cycle.closingDay } : {}),
      ...(cycle.dueDay !== undefined ? { due_day: cycle.dueDay } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", cardId)
    .eq("user_id", userId)
    .select(CARD_SELECT)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new CreditCardDomainError("CARD_NOT_FOUND", "Cartão não encontrado.");
  return toCard(data);
}

export async function setCreditCardActive(
  supabase: AuthedClient,
  userId: string,
  cardId: string,
  active: boolean,
): Promise<{ card: CreditCard; activeCommitmentsCount: number }> {
  const card = await getOwnedCreditCard(supabase, userId, cardId, { requireActive: false });
  const commitmentQuery = cardsClient(supabase)
    .from("commitments")
    .select("id")
    .eq("user_id", userId)
    .eq("card_id", card.id)
    .eq("active", "true");
  const { data: commitments, error: commitmentsError } = await commitmentQuery;
  if (commitmentsError) throw commitmentsError;
  const { data, error } = await cardsClient(supabase)
    .from("credit_cards")
    .update({ active, updated_at: new Date().toISOString() })
    .eq("id", cardId)
    .eq("user_id", userId)
    .select(CARD_SELECT)
    .maybeSingle();
  if (error || !data)
    throw error ?? new CreditCardDomainError("CARD_NOT_FOUND", "Cartão não encontrado.");
  return { card: toCard(data), activeCommitmentsCount: commitments?.length ?? 0 };
}
