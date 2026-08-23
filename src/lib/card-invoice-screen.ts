import type { CardInvoiceCharge } from "@/lib/card-invoice-read-model.server";
import type { CardInvoicePaymentStatus } from "@/lib/card-invoice-payment.server";

export type InvoiceChargeGroup = {
  date: string;
  charges: CardInvoiceCharge[];
};

export function groupInvoiceChargesByDate(
  charges: readonly CardInvoiceCharge[],
): InvoiceChargeGroup[] {
  const groups = new Map<string, CardInvoiceCharge[]>();
  for (const charge of charges) {
    const group = groups.get(charge.occurredAt) ?? [];
    group.push(charge);
    groups.set(charge.occurredAt, group);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => right.localeCompare(left))
    .map(([date, groupedCharges]) => ({ date, charges: groupedCharges }));
}

export function formatInvoiceStatus(status: CardInvoicePaymentStatus): string {
  const labels: Record<CardInvoicePaymentStatus, string> = {
    UNPAID: "Em aberto",
    PARTIALLY_PAID: "Parcialmente paga",
    PAID: "Paga",
    ADJUSTMENT_REQUIRED: "Em ajuste",
    EMPTY: "Sem cobranças",
  };
  return labels[status];
}

export function formatInstallmentLabel(
  installment: CardInvoiceCharge["installment"],
): string | null {
  return installment ? `Parcela ${installment.current}/${installment.total}` : null;
}

export function classifyInvoiceError(error: unknown): {
  title: string;
  description: string;
  isNotFound: boolean;
} {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("Cartão não encontrado")) {
    return {
      title: "Fatura não encontrada",
      description: "Não encontramos esta fatura para a sua conta.",
      isNotFound: true,
    };
  }
  return {
    title: "Não foi possível carregar a fatura",
    description: "Tente novamente em instantes. Nenhuma ação financeira foi realizada.",
    isNotFound: false,
  };
}
