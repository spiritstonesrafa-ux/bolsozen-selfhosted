import { describe, expect, it } from "vitest";
import { findPendingDeleteClarification } from "@/lib/zen-delete-clarification";

describe("findPendingDeleteClarification", () => {
  it("combines an amount answer with the ambiguous delete request", () => {
    expect(
      findPendingDeleteClarification(
        [
          { role: "user", text: "Apague o mercado de ontem" },
          {
            role: "assistant",
            text: "Encontrei mais de um lançamento correspondente.",
          },
          { role: "user", text: "O de 31 reais" },
        ],
        "O de 31 reais",
      ),
    ).toEqual({
      kind: "pending",
      combinedText: "Apague o mercado de ontem O de 31 reais",
    });
  });

  it("returns the exact target for a vague confirmation", () => {
    expect(
      findPendingDeleteClarification(
        [
          { role: "user", text: "Apague o mercado de ontem" },
          {
            role: "assistant",
            text: "Encontrei este lançamento.",
            metadata: { deleteTransactionId: "t1" },
          },
          { role: "user", text: "sim" },
        ],
        "sim",
      ),
    ).toEqual({ kind: "confirmation", transactionId: "t1" });
  });

  it("does not resurrect a cancelled delete", () => {
    expect(
      findPendingDeleteClarification(
        [
          { role: "user", text: "Apague o mercado de ontem" },
          {
            role: "assistant",
            text: "Encontrei este lançamento.",
            metadata: { deleteTransactionId: "t1" },
          },
          { role: "user", text: "Esquece isso" },
          { role: "assistant", text: "Tudo bem, não excluí nada." },
          { role: "user", text: "sim" },
        ],
        "sim",
      ),
    ).toBeNull();
  });

  it("does not consume a payment cancellation without delete context", () => {
    expect(
      findPendingDeleteClarification([{ role: "user", text: "Paguei a fatura do Nubank" }], "não"),
    ).toBeNull();
  });

  it("DEL-PEND-01 keeps a cancelled delete from writing", () => {
    expect(
      findPendingDeleteClarification(
        [
          { role: "user", text: "Apague o mercado de ontem" },
          { role: "assistant", text: "Encontrei mais de um lançamento correspondente." },
          { role: "user", text: "O de 31" },
          {
            role: "assistant",
            text: "Encontrei este lançamento.",
            metadata: { deleteTransactionId: "t1" },
          },
          { role: "user", text: "não" },
        ],
        "não",
      ),
    ).toEqual({ kind: "cancelled" });
  });

  it("DEL-PEND-02 lets a new ambiguity create a new pending after cancellation", () => {
    expect(
      findPendingDeleteClarification(
        [
          { role: "user", text: "Apague o mercado de ontem" },
          { role: "assistant", text: "Encontrei mais de um lançamento correspondente." },
          { role: "user", text: "O de 31" },
          {
            role: "assistant",
            text: "Encontrei este lançamento.",
            metadata: { deleteTransactionId: "t1" },
          },
          { role: "user", text: "não" },
          { role: "assistant", text: "Tudo bem, não excluí nada." },
          { role: "user", text: "sim" },
          { role: "assistant", text: "A análise por IA está desativada." },
          { role: "user", text: "Apague o mercado de ontem" },
          { role: "assistant", text: "Encontrei mais de um lançamento correspondente." },
          { role: "user", text: "O de 31" },
        ],
        "O de 31",
      ),
    ).toEqual({
      kind: "pending",
      combinedText: "Apague o mercado de ontem O de 31",
    });
  });

  it("DEL-PEND-03 does not let an old cancellation suppress a new confirmation", () => {
    expect(
      findPendingDeleteClarification(
        [
          { role: "user", text: "Apague o mercado de ontem" },
          { role: "assistant", text: "Encontrei mais de um lançamento correspondente." },
          { role: "user", text: "O de 31" },
          {
            role: "assistant",
            text: "Encontrei este lançamento.",
            metadata: { deleteTransactionId: "t1" },
          },
          { role: "user", text: "não" },
          { role: "assistant", text: "Tudo bem, não excluí nada." },
          { role: "user", text: "Apague o mercado de ontem" },
          { role: "assistant", text: "Encontrei mais de um lançamento correspondente." },
          { role: "user", text: "O de 31" },
        ],
        "O de 31",
      ),
    ).toMatchObject({ kind: "pending" });
  });

  it("DEL-PEND-04 keeps a stale sim from resurrecting a cancelled confirmation", () => {
    expect(
      findPendingDeleteClarification(
        [
          { role: "user", text: "Apague o mercado de ontem" },
          {
            role: "assistant",
            text: "Encontrei este lançamento.",
            metadata: { deleteTransactionId: "t1" },
          },
          { role: "user", text: "não" },
          { role: "assistant", text: "Tudo bem, não excluí nada." },
          { role: "user", text: "sim" },
        ],
        "sim",
      ),
    ).toBeNull();
  });

  it("DEL-PEND-05 keeps a cancelled flow isolated from a later delete flow", () => {
    const result = findPendingDeleteClarification(
      [
        { role: "user", text: "Apague o mercado de ontem" },
        { role: "assistant", text: "Encontrei mais de um lançamento correspondente." },
        { role: "user", text: "não" },
        { role: "assistant", text: "Tudo bem, não excluí nada." },
        { role: "user", text: "Apague o mercado de ontem" },
        { role: "assistant", text: "Encontrei mais de um lançamento correspondente." },
        { role: "user", text: "O de 31" },
      ],
      "O de 31",
    );
    expect(result).toMatchObject({ kind: "pending" });
  });

  it("ignores a stale delete confirmation after another topic or assistant reply", () => {
    expect(
      findPendingDeleteClarification(
        [
          { role: "user", text: "Apague o mercado de ontem" },
          {
            role: "assistant",
            text: "Encontrei este lançamento.",
            metadata: { deleteTransactionId: "t1" },
          },
          { role: "user", text: "Paguei a fatura do Nubank" },
          { role: "assistant", text: "Registrar pagamento da fatura?" },
          { role: "user", text: "sim" },
        ],
        "sim",
      ),
    ).toBeNull();
  });

  it("ignores a completed delete when replying sim later", () => {
    expect(
      findPendingDeleteClarification(
        [
          { role: "user", text: "Apague o mercado de ontem" },
          {
            role: "assistant",
            text: "Encontrei este lançamento.",
            metadata: { deleteTransactionId: "t1" },
          },
          { role: "user", text: "sim" },
          { role: "assistant", text: "Excluí o gasto de mercado." },
          { role: "user", text: "sim" },
        ],
        "sim",
      ),
    ).toBeNull();
  });
});
