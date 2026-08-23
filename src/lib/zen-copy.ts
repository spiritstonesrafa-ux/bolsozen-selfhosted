import { formatMoney } from "@/lib/format";

export function greeting(name: string): string {
  const hour = new Date().getHours();
  if (hour < 12) return `Bom dia, ${name}`;
  if (hour < 18) return `Boa tarde, ${name}`;
  return `Boa noite, ${name}`;
}

export type DaySummary = {
  income: number;
  expense: number;
  count: number;
};

export function dayMessage(day: DaySummary, monthBalance: number): string {
  if (day.count === 0) {
    return "Nenhum registro hoje ainda. Quando quiser, é só me contar em uma frase.";
  }
  if (day.expense === 0 && day.income > 0) {
    return `Só entradas hoje: ${formatMoney(day.income)}. Dia leve para o seu bolso.`;
  }
  if (day.income > day.expense) {
    return `Hoje entrou mais do que saiu. Isso ajuda o seu mês a fechar tranquilo.`;
  }
  if (monthBalance >= 0) {
    return `Você gastou ${formatMoney(day.expense)} hoje e o mês segue no azul. Está no controle.`;
  }
  return `Você registrou ${formatMoney(day.expense)} hoje. Sem cobrança: o importante é continuar anotando.`;
}

export function goalMessage(progress: number, completed: boolean): string {
  if (completed) return "Meta conquistada! Que orgulho da sua constância. 🎉";
  if (progress === 0) return "Todo começo conta. O primeiro depósito é o mais poderoso.";
  if (progress < 25) return "Você já saiu do zero. Um pouquinho por semana faz diferença.";
  if (progress < 50) return "Bom ritmo! Você já está construindo esse sonho.";
  if (progress < 75) return "Metade do caminho ficou para trás. Continue assim.";
  if (progress < 100) return "Falta pouco! Dá para sentir o gostinho da conquista.";
  return "Você chegou lá. Aproveite com tranquilidade.";
}
