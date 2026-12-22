import { it } from "vitest";
import assert from "node:assert/strict";
import { extractFinancialAmount, extractFinancialAmounts } from "./financial-value-parser.server";
import { parseNaturalDate } from "./date-intent-parser.server";
import {
  categoryFor,
  cleanDescription,
  queryCategoryCandidate,
  isFinancialQuery,
  editAmount,
  editDescription,
  editTerm,
  TRANSACTION_EDIT_WORDS,
  fold,
  RECURRING_MARKER as recurringMarker,
  RECURRING_DAY_PATTERN as recurringDay,
} from "./financial-intent-router.server";
it("parses values, dates, categories and edits with production modules", () => {
  const netflix = "Netflix 39 todo m\u00eas no dia 5";
  const academia = "Academia 90 por m\u00eas dia 15";
  assert.deepEqual(extractFinancialAmounts(netflix), [39]);
  assert.equal(extractFinancialAmount(academia), 90);
  assert.equal(extractFinancialAmount("Recebi 200 reais dia 05/08"), 200);
  assert.deepEqual(extractFinancialAmounts("Comprei celular em 10x de 180"), [180]);
  assert.equal(extractFinancialAmount("Gastei 30 reais ontem"), 30);

  assert.equal(recurringMarker.test(fold("Recebi 200 reais dia 05/08")), false);
  assert.equal(recurringMarker.test(fold(netflix)), true);
  assert.equal(recurringMarker.test(fold(academia)), true);
  assert.equal(recurringDay.exec(fold(netflix))?.[1], "5");
  function point(text: string) {
    const d = parseNaturalDate(text, baseDate);
    assert.equal(d.kind, "point");
    return d.date;
  }
  function period(text: string) {
    const d = parseNaturalDate(text, baseDate);
    assert.equal(d.kind, "period");
    return d.period;
  }
  const baseDate = new Date("2026-08-11T12:00:00-03:00");
  assert.deepEqual(parseNaturalDate("Recebi 1500 reais de sal\u00e1rio no dia 5", baseDate), {
    kind: "point",
    safe: true,
    expression: "no dia 5",
    date: "2026-08-05",
    confirmation: "com data de no dia 5",
    dayOfMonth: 5,
  });
  assert.equal(point("Recebi 200 reais dia 05/08"), "2026-08-05");
  assert.equal(point("Gastei 30 reais ontem no mercado"), "2026-08-10");
  assert.equal(
    parseNaturalDate("Gastei 50 reais no come\u00e7o do m\u00eas", baseDate).kind,
    "ambiguous",
  );
  assert.deepEqual(period("Gastei 50 reais com mercado em julho"), {
    start: "2026-07-01",
    end: "2026-07-31",
    label: "julho",
  });
  assert.deepEqual(period("Gastei 50 reais com alimentacao em julho de 2026"), {
    start: "2026-07-01",
    end: "2026-07-31",
    label: "julho de 2026",
  });
  assert.equal(categoryFor("Recebi 200 reais dia 05/08", true), "Outros");
  assert.equal(categoryFor("Recebi 1500 reais de sal\u00e1rio", true), "Sal\u00e1rio");
  assert.equal(cleanDescription("Academia 90 por m\u00eas dia 15", "x"), "Academia");
  assert.equal(cleanDescription("Netflix 39 todo m\u00eas no dia 5", "x"), "Netflix");
  assert.equal(cleanDescription("Internet 120 todo dia 10", "x"), "Internet");
  const advancedQueries = [
    "Quanto gastei com mercado este mês?",
    "Quanto gastei com alimentação mês passado?",
    "Quanto gastei com mercado semana passada?",
    "Quanto recebi de salário este mês?",
    "Qual foi meu maior gasto este mês?",
    "Qual foi meu maior gasto mês passado?",
    "Em qual categoria eu mais gastei este mês?",
    "Quanto gastei por categoria este mês?",
    "Quanto gastei com mercado em julho?",
    "Quanto gastei com alimentação em julho de 2026?",
  ];
  for (const query of advancedQueries) assert.equal(isFinancialQuery(fold(query)), true, query);
  assert.equal(queryCategoryCandidate(fold("Quanto gastei com isso mês passado?")), "isso");
  assert.equal(queryCategoryCandidate(fold("Quanto gastei com mercado este mês?")), "mercado");
  assert.deepEqual(editAmount([22], fold("Corrige para 22 reais")), { next: 22 });
  assert.deepEqual(editAmount([47, 42], fold("O mercado de ontem foi 47, não 42")), {
    next: 47,
    previous: 42,
  });
  assert.equal(TRANSACTION_EDIT_WORDS.test(fold("Troca meu último gasto para Alimentação")), true);
  assert.equal(TRANSACTION_EDIT_WORDS.test(fold("Esse gasto foi ontem")), true);
  assert.equal(editDescription("Muda a descrição para almoço"), "almoço");
  assert.equal(editDescription("Esse gasto foi almoço com Ana"), "almoço com Ana");
  assert.equal(editDescription("Esse gasto foi ontem"), undefined);
  assert.equal(editTerm("Corrige meu gasto de farmácia de ontem"), "farmacia");
  assert.equal(editTerm("O mercado de ontem foi 47, não 42", "Mercado"), undefined);
});
