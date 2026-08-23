import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { activateCashBalance, getCashBalance } from "@/lib/cash-balance.server";

const openingBalance = z.number().finite().min(0).max(999999999);

export const getCashBalanceAction = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) => getCashBalance(context.supabase, context.userId));

export const activateCashBalanceAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ openingBalance }).parse(input))
  .handler(({ context, data }) =>
    activateCashBalance(context.supabase, context.userId, data.openingBalance),
  );
