import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { localMonthRange } from "@/lib/local-date";

export type AuthedClient = ReturnType<typeof createAuthedClient>;

export function createAuthedClient(token: string) {
  const url = process.env["SUPABASE_URL"]!;
  const key = process.env["SUPABASE_PUBLISHABLE_KEY"]!;
  return createClient<Database>(url, key, {
    global: {
      headers: { Authorization: `Bearer ${token}` },
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        if (headers.get("Authorization") === `Bearer ${key}`) headers.delete("Authorization");
        headers.set("apikey", key);
        return fetch(input, { ...init, headers });
      },
    },
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
}

export function monthRange(): { start: string; end: string } {
  return localMonthRange();
}

export function previousMonthRange(): { start: string; end: string } {
  const current = localMonthRange();
  const start = new Date(`${current.start}T00:00:00Z`);
  start.setUTCMonth(start.getUTCMonth() - 1);
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth() + 1;
  const end = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: `${year}-${String(month).padStart(2, "0")}-01`,
    end: `${year}-${String(month).padStart(2, "0")}-${String(end).padStart(2, "0")}`,
  };
}

export function toISODate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}
