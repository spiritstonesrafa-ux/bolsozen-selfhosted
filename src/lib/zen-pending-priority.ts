const AMOUNT =
  /(?:r\$\s*)?(?:\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais?|rs?)?/i;
const QUERY =
  /\b(?:fatura|vence|vencimento|fecha|fechamento|est[aá]\s+paga|j[aá]\s+paguei|quanto\s+paguei|pagamento\s+registrado)\b/i;
const CARD_QUERY =
  /\b(?:quanto|qual)\b.*\b(?:cart[aã]o|cartoes|cartões)\b|\b(?:cart[aã]o|cartoes|cartões)\b.*\b(?:quanto|qual|pagar|pago)\b/i;
const FINANCIAL_QUERY =
  /\b(?:quanto|qual|quais|onde)\b.*\b(?:gastei|gasto|gastos?|despesas?|recebi|receitas?|entrou|saldo|categoria|mercado|supermercado|restaurante|recorr[eê]ncia|assinatura)\b/i;
const DESTRUCTIVE =
  /\b(?:apagar|apague|apaga|excluir|exclua|exclui|remover|remova|remove|deletar|delete|deleta)\b/i;
const WRITE = /\b(?:comprei|gastei|passei|abasteci|abastecer|coloquei|paguei)\b/i;
const EXPLICIT_LATEST_EDIT =
  /\b(?:corrige|corrigir|altera|alterar|troca|trocar|muda|mudar|renomeia|renomear)\b.*(?:\b(?:ultimo|ultima|mais recente)\b.*\b(?:gasto|despesa|compra|receita|lancamento)\b|\b(?:gasto|despesa|compra|receita|lancamento)\b.*\b(?:ultimo|ultima|mais recente)\b)/i;

/**
 * Identifies a complete new financial intent that must not be merged into an
 * older clarification. Short card/value answers intentionally do not match.
 */
export function isFreshExplicitFinancialIntent(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  const folded = normalized.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (
    QUERY.test(normalized) ||
    CARD_QUERY.test(normalized) ||
    FINANCIAL_QUERY.test(normalized) ||
    DESTRUCTIVE.test(normalized) ||
    EXPLICIT_LATEST_EDIT.test(folded)
  )
    return true;
  return WRITE.test(normalized) && AMOUNT.test(normalized);
}
