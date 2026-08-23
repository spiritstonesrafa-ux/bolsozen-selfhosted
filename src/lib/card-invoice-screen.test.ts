import { describe, expect, it } from "vitest";
import {
  formatInvoiceStatus,
  formatInstallmentLabel,
  groupInvoiceChargesByDate,
  classifyInvoiceError,
  type InvoiceChargeGroup,
} from "@/lib/card-invoice-screen";
import type { CardInvoiceCharge } from "@/lib/card-invoice-read-model.server";

const charges: CardInvoiceCharge[] = [
  {
    id: "2",
    transactionId: "2",
    occurredAt: "2026-08-12",
    description: "Almoço",
    category: "Alimentação",
    amount: 40,
    paymentMethod: "credit_card",
    billingClosingDate: "2026-08-20",
    billingDueDate: "2026-08-28",
    installment: null,
  },
  {
    id: "1",
    transactionId: "1",
    occurredAt: "2026-08-12",
    description: "Mercado",
    category: "Mercado",
    amount: 100,
    paymentMethod: "credit_card",
    billingClosingDate: "2026-08-20",
    billingDueDate: "2026-08-28",
    installment: { current: 2, total: 6, totalAmount: 600 },
  },
];

describe("card invoice screen view model", () => {
  it("groups charges by civil date without recalculating amounts", () => {
    const groups = groupInvoiceChargesByDate(charges);
    expect(groups).toEqual<InvoiceChargeGroup[]>([{ date: "2026-08-12", charges }]);
    expect(groups[0]?.charges[1]?.amount).toBe(100);
  });

  it("provides textual status labels independent of color", () => {
    expect(formatInvoiceStatus("UNPAID")).toBe("Em aberto");
    expect(formatInvoiceStatus("PARTIALLY_PAID")).toBe("Parcialmente paga");
    expect(formatInvoiceStatus("PAID")).toBe("Paga");
    expect(formatInvoiceStatus("EMPTY")).toBe("Sem cobranças");
    expect(formatInvoiceStatus("ADJUSTMENT_REQUIRED")).toBe("Em ajuste");
  });

  it("formats installment labels without inventing a parcel for simple purchases", () => {
    expect(formatInstallmentLabel(charges[1]?.installment ?? null)).toBe("Parcela 2/6");
    expect(formatInstallmentLabel(charges[0]?.installment ?? null)).toBeNull();
  });

  it("keeps unexpected loader errors separate from safe not-found", () => {
    expect(classifyInvoiceError(new Error("Cartão não encontrado"))).toEqual({
      title: "Fatura não encontrada",
      description: "Não encontramos esta fatura para a sua conta.",
      isNotFound: true,
    });
    expect(classifyInvoiceError(new Error("database unavailable"))).toEqual({
      title: "Não foi possível carregar a fatura",
      description: "Tente novamente em instantes. Nenhuma ação financeira foi realizada.",
      isNotFound: false,
    });
  });
});
