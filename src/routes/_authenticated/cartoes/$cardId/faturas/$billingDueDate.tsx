import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  CircleAlert,
  CreditCard,
  ReceiptText,
  WalletCards,
} from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import type { CardInvoiceCharge, CardInvoiceReadModel } from "@/lib/card-invoice-read-model.server";
import { cardInvoiceRequestSchema } from "@/lib/card-invoice-schema";
import { getCardInvoice } from "@/lib/card-invoice.functions";
import { PAYMENT_METHOD_LABELS } from "@/lib/payment-methods";
import { queryKeys } from "@/lib/query-keys";
import {
  classifyInvoiceError,
  formatInstallmentLabel,
  formatInvoiceStatus,
  groupInvoiceChargesByDate,
} from "@/lib/card-invoice-screen";
import { formatDate, formatMoney } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/cartoes/$cardId/faturas/$billingDueDate")({
  head: () => ({
    meta: [
      { title: "Fatura detalhada — BolsoZen" },
      { name: "description", content: "Veja as compras que formam a fatura do cartão." },
    ],
  }),
  component: CardInvoicePage,
});

function CardInvoicePage() {
  const { cardId, billingDueDate } = Route.useParams();
  const fetchInvoice = useServerFn(getCardInvoice);
  const [selectedCharge, setSelectedCharge] = useState<CardInvoiceCharge | null>(null);
  const request = cardInvoiceRequestSchema.safeParse({ cardId, billingDueDate });
  const query = useQuery({
    queryKey: [...queryKeys.cardInvoice, cardId, billingDueDate],
    enabled: request.success,
    queryFn: () =>
      fetchInvoice({ data: request.success ? request.data : { cardId, billingDueDate } }),
  });

  if (!request.success) return <InvalidParams />;
  if (query.isLoading) return <InvoiceLoading />;
  if (query.isError || !query.data) return <InvoiceError error={query.error} />;

  return (
    <InvoiceContent
      invoice={query.data}
      selectedCharge={selectedCharge}
      onSelect={setSelectedCharge}
    />
  );
}

function InvoiceLoading() {
  return (
    <AppShell title="Fatura" subtitle="Carregando os detalhes">
      <div className="space-y-4" aria-label="Carregando fatura" aria-busy="true">
        <Skeleton className="h-32 rounded-3xl" />
        <Skeleton className="h-24 rounded-3xl" />
        <Skeleton className="h-52 rounded-3xl" />
      </div>
    </AppShell>
  );
}

function InvalidParams() {
  return (
    <InvoiceMessage
      title="Fatura não encontrada"
      description="O cartão ou a data desta fatura não são válidos."
    />
  );
}

function InvoiceError({ error }: { error: Error | null }) {
  const state = classifyInvoiceError(error);
  return (
    <InvoiceMessage title={state.title} description={state.description} error={!state.isNotFound} />
  );
}

function InvoiceMessage({
  title,
  description,
  error = false,
}: {
  title: string;
  description: string;
  error?: boolean;
}) {
  return (
    <AppShell title="Fatura" subtitle="Detalhes do cartão">
      <Alert variant={error ? "destructive" : "default"} className="mt-4">
        {error ? <CircleAlert className="h-4 w-4" aria-hidden="true" /> : null}
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{description}</AlertDescription>
      </Alert>
      <Button asChild variant="outline" className="mt-4 rounded-2xl">
        <Link to="/orcamentos" search={{ tab: "cards" }}>
          Voltar para Cartões
        </Link>
      </Button>
    </AppShell>
  );
}

function InvoiceContent({
  invoice,
  selectedCharge,
  onSelect,
}: {
  invoice: CardInvoiceReadModel;
  selectedCharge: CardInvoiceCharge | null;
  onSelect: (charge: CardInvoiceCharge | null) => void;
}) {
  const groups = groupInvoiceChargesByDate(invoice.charges);
  const status = formatInvoiceStatus(invoice.summary.status);
  const openerIdRef = useRef<string | null>(null);
  const hadSelectedCharge = useRef(false);
  useEffect(() => {
    if (selectedCharge) {
      hadSelectedCharge.current = true;
      return;
    }
    if (hadSelectedCharge.current) {
      hadSelectedCharge.current = false;
      const openerId = openerIdRef.current;
      globalThis.setTimeout(() => {
        if (!openerId) return;
        document.querySelector<HTMLButtonElement>(`button[data-charge-id="${openerId}"]`)?.focus();
      }, 0);
    }
  }, [selectedCharge]);
  return (
    <AppShell
      title="Fatura detalhada"
      subtitle={`${invoice.card.name} · vence ${formatDate(invoice.cycle.billingDueDate)}`}
      action={
        <Button asChild variant="ghost" size="icon" className="rounded-full" aria-label="Voltar">
          <Link to="/orcamentos" search={{ tab: "cards" }}>
            <ArrowLeft aria-hidden="true" />
          </Link>
        </Button>
      }
    >
      <div className="space-y-4 pb-8" data-testid="card-invoice-screen">
        <section aria-labelledby="invoice-heading" className="space-y-3">
          <div className="flex items-start gap-3">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
              <CreditCard className="h-6 w-6" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 id="invoice-heading" className="text-xl font-semibold">
                Fatura do cartão {invoice.card.name}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Fecha em{" "}
                {invoice.cycle.billingClosingDate
                  ? formatDate(invoice.cycle.billingClosingDate)
                  : invoice.charges.length
                    ? "Por compra"
                    : "—"}
                {" · "}vence em {formatDate(invoice.cycle.billingDueDate)}
              </p>
              <Badge variant="secondary" className="mt-2" aria-label={`Status: ${status}`}>
                {status}
              </Badge>
            </div>
          </div>
        </section>

        <SummaryCard invoice={invoice} status={status} />
        <ChargesSection
          groups={groups}
          onSelect={(charge) => {
            openerIdRef.current = charge.id;
            onSelect(charge);
          }}
        />
        <SettlementsSection invoice={invoice} />
      </div>
      <ChargeDetail
        charge={selectedCharge}
        cardName={invoice.card.name}
        openerId={openerIdRef.current}
        onClose={() => onSelect(null)}
      />
    </AppShell>
  );
}

function SummaryCard({ invoice, status }: { invoice: CardInvoiceReadModel; status: string }) {
  return (
    <Card aria-labelledby="invoice-summary-heading" className="rounded-3xl">
      <CardHeader className="pb-3">
        <h2
          id="invoice-summary-heading"
          className="flex items-center gap-2 text-base font-semibold"
        >
          <ReceiptText className="h-4 w-4 text-primary" aria-hidden="true" />
          Resumo da fatura
        </h2>
        <CardDescription>
          Ciclo com vencimento em {formatDate(invoice.cycle.billingDueDate)} · {status}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Metric label="Total da fatura" value={invoice.summary.gross} />
        <Metric label="Pago" value={invoice.summary.paid} />
        <Metric label="Restante" value={invoice.summary.remaining} emphasized />
        <Metric label="Cobranças" value={invoice.summary.chargeCount} numeric={false} />
      </CardContent>
    </Card>
  );
}

function Metric({
  label,
  value,
  emphasized = false,
  numeric = true,
}: {
  label: string;
  value: number;
  emphasized?: boolean;
  numeric?: boolean;
}) {
  return (
    <div className="min-w-0 rounded-2xl bg-muted/60 p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={`mt-1 truncate text-base font-bold tabular-nums ${emphasized ? "text-primary" : ""}`}
      >
        {numeric ? formatMoney(value) : value}
      </p>
    </div>
  );
}

function ChargesSection({
  groups,
  onSelect,
}: {
  groups: ReturnType<typeof groupInvoiceChargesByDate>;
  onSelect: (charge: CardInvoiceCharge) => void;
}) {
  return (
    <section aria-labelledby="charges-heading">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 id="charges-heading" className="text-lg font-semibold">
            Compras da fatura
          </h2>
          <p className="text-sm text-muted-foreground">O que formou este total</p>
        </div>
      </div>
      {groups.length === 0 ? (
        <Card className="rounded-3xl">
          <CardContent className="p-6 text-center text-sm text-muted-foreground">
            Nenhuma compra encontrada nesta fatura.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {groups.map((group) => (
            <Card key={group.date} className="rounded-3xl">
              <CardHeader className="pb-2 pt-4">
                <CardTitle className="text-sm capitalize">{formatDate(group.date)}</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <ul
                  className="divide-y divide-border"
                  aria-label={`Compras de ${formatDate(group.date)}`}
                >
                  {group.charges.map((charge) => (
                    <li key={charge.id}>
                      <button
                        type="button"
                        className="flex w-full items-center gap-3 p-4 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                        data-charge-id={charge.id}
                        onClick={() => onSelect(charge)}
                        aria-label={`Detalhar ${charge.description}, ${formatMoney(charge.amount)}`}
                      >
                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-muted text-foreground">
                          <ReceiptText className="h-5 w-5" aria-hidden="true" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold">
                            {charge.description}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {charge.category}
                            {formatInstallmentLabel(charge.installment)
                              ? ` · ${formatInstallmentLabel(charge.installment)}`
                              : ""}
                          </span>
                        </span>
                        <span className="shrink-0 text-sm font-semibold tabular-nums">
                          {formatMoney(charge.amount)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}

function SettlementsSection({ invoice }: { invoice: CardInvoiceReadModel }) {
  return (
    <section aria-labelledby="settlements-heading">
      <div className="mb-3 flex items-center gap-2">
        <WalletCards className="h-5 w-5 text-primary" aria-hidden="true" />
        <div>
          <h2 id="settlements-heading" className="text-lg font-semibold">
            Pagamentos da fatura
          </h2>
          <p className="text-sm text-muted-foreground">Pagamentos não são novas compras.</p>
        </div>
      </div>
      <Card className="rounded-3xl">
        {invoice.settlements.length === 0 ? (
          <CardContent className="p-6 text-center text-sm text-muted-foreground">
            Nenhum pagamento registrado nesta fatura.
          </CardContent>
        ) : (
          <CardContent className="p-0">
            <ul className="divide-y divide-border" aria-label="Pagamentos da fatura">
              {invoice.settlements.map((settlement) => (
                <li key={settlement.id} className="flex items-center gap-3 p-4">
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">Pagamento da fatura</span>
                    <span className="block text-xs text-muted-foreground">
                      {formatDate(settlement.paidAt.slice(0, 10))}
                    </span>
                  </span>
                  <span className="shrink-0 text-sm font-semibold tabular-nums">
                    {formatMoney(settlement.amount)}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        )}
      </Card>
    </section>
  );
}

function ChargeDetail({
  charge,
  cardName,
  openerId,
  onClose,
}: {
  charge: CardInvoiceCharge | null;
  cardName: string;
  openerId: string | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={charge !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto rounded-3xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (openerId) {
            document
              .querySelector<HTMLButtonElement>(`button[data-charge-id="${openerId}"]`)
              ?.focus();
          }
        }}
      >
        {charge ? (
          <>
            <DialogHeader>
              <DialogTitle>Detalhe da compra</DialogTitle>
              <DialogDescription>{charge.description}</DialogDescription>
            </DialogHeader>
            <dl className="grid gap-3 text-sm">
              <DetailRow label="Valor nesta fatura" value={formatMoney(charge.amount)} />
              <DetailRow label="Categoria" value={charge.category} />
              <DetailRow label="Data" value={formatDate(charge.occurredAt)} />
              <DetailRow label="Cartão" value={cardName} />
              <DetailRow
                label="Método de pagamento"
                value={PAYMENT_METHOD_LABELS[charge.paymentMethod] ?? charge.paymentMethod}
              />
              <DetailRow label="Fechamento" value={formatDate(charge.billingClosingDate)} />
              <DetailRow label="Vencimento" value={formatDate(charge.billingDueDate)} />
              {charge.installment ? (
                <>
                  <DetailRow
                    label="Parcela"
                    value={formatInstallmentLabel(charge.installment)!.replace("Parcela ", "")}
                  />
                  {charge.installment.totalAmount != null ? (
                    <DetailRow
                      label="Valor total da compra"
                      value={formatMoney(charge.installment.totalAmount)}
                    />
                  ) : null}
                </>
              ) : null}
            </dl>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-border pb-2 last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}
