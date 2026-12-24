import { z } from "zod";
import type { Json } from "@/integrations/supabase/types";
import type { AuthedClient } from "./finance.server";

const uuid = z.guid();
const stamp = z.iso.datetime({ offset: true });
const amount = z.number().positive().multipleOf(0.01);
const nonnegative = z.number().nonnegative().multipleOf(0.01);
const row = z.looseObject({ id: uuid, user_id: uuid, created_at: stamp });
const edited = row.extend({ updated_at: stamp });
const budget = edited.extend({ period_start: z.iso.date(), limit_amount: amount });
const collections = {
  transactions: z.array(
    row.extend({
      kind: z.enum(["income", "expense"]),
      amount,
      description: z.string(),
      category: z.string(),
      occurred_at: z.iso.date(),
      parceled: z.boolean(),
      card_id: uuid.nullish(),
      commitment_id: uuid.nullish(),
      billing_due_date: z.iso.date().nullish(),
      billing_closing_date: z.iso.date().nullish(),
    }),
  ),
  goals: z.array(
    row.extend({
      title: z.string().min(1),
      completed: z.boolean(),
      target_amount: amount,
      saved_amount: nonnegative,
    }),
  ),
  commitments: z.array(
    edited.extend({
      amount,
      description: z.string(),
      category: z.string(),
      commitment_type: z.enum(["recurring", "installment"]),
      transaction_kind: z.enum(["income", "expense"]),
      active: z.boolean(),
      auto_generate: z.boolean(),
      card_id: uuid.nullish(),
      next_charge_at: z.iso.date().nullish(),
    }),
  ),
  credit_cards: z.array(edited.extend({ name: z.string().min(1), active: z.boolean() })),
  card_budgets: z.array(budget.extend({ card_id: uuid })),
  category_budgets: z.array(budget.extend({ category: z.string() })),
  card_settlements: z.array(
    edited.extend({ card_id: uuid, amount, billing_due_date: z.iso.date(), paid_at: stamp }),
  ),
};
const timestamps = { created_at: stamp, updated_at: stamp };
const schema = z.object({
  ...collections,
  version: z.literal(1).optional(),
  owner_id: uuid.optional(),
  exported_at: stamp,
  counts: z.record(z.string(), z.int().nonnegative()),
  profile: z.object({ display_name: z.string(), theme: z.string() }).nullable(),
  cash_balance_settings: z
    .object({ ...timestamps, opening_balance: nonnegative, activated_at: stamp })
    .nullable(),
  notification_preferences: z
    .object({
      ...timestamps,
      daily_reminder_enabled: z.boolean(),
      daily_reminder_time: z.string().nullable(),
      timezone: z.string().nullable(),
    })
    .nullable(),
});
const plan = z.object({
  applied: z.boolean(),
  revision: z.string(),
  added: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
  counts: z.record(z.string(), z.int().nonnegative()),
});

export function parseBackup(raw: string, owner: string) {
  const backup = schema.parse(JSON.parse(raw));
  if (
    (backup.owner_id !== undefined && backup.owner_id !== owner) ||
    (backup.version && !backup.owner_id)
  )
    throw new Error("Conta incorreta.");
  let total = 0;
  for (const key of Object.keys(collections) as (keyof typeof collections)[]) {
    const rows = backup[key];
    if (
      rows.length !== backup.counts[key] ||
      new Set(rows.map((r) => r.id)).size !== rows.length ||
      rows.some((r) => r.user_id !== owner)
    )
      throw new Error("Coleção inválida.");
    total += rows.length;
  }
  if (!backup.owner_id && !total) throw new Error("Conta desconhecida.");
  return backup;
}

export async function restoreFinancialBackup(
  supabase: AuthedClient,
  userId: string,
  raw: string,
  revision?: string,
) {
  let payload;
  try {
    payload = parseBackup(raw, userId);
  } catch {
    return {
      ok: false as const,
      message:
        "Arquivo incompleto, inválido ou de outra conta. Escolha um backup JSON do BolsoZen.",
    };
  }
  const { data, error } = await supabase.rpc("restore_financial_backup", {
    p_backup: payload as Json,
    ...(revision ? { p_revision: revision } : {}),
  });
  if (error)
    return {
      ok: false as const,
      message: error.message.includes("mudaram")
        ? "Os dados mudaram. Selecione o arquivo novamente para revisar."
        : "Não foi possível restaurar. Verifique os vínculos, as faturas e possíveis registros em conflito.",
    };
  return { ok: true as const, plan: plan.parse(data) };
}
