type Page<Row> = { data: Row[] | null; error: { message: string } | null; count?: number | null };

// Rebuild the query each time. An API cap may be lower than the requested limit.
export async function readAllById<Row extends { id: string }>(
  page: (after?: string) => PromiseLike<Page<Row>>,
  verifyCount = false,
): Promise<Row[]> {
  const rows: Row[] = [];
  let expected: number | undefined;
  let cursor: string | undefined;
  for (;;) {
    const { data, error, count } = await page(cursor);
    if (error) throw new Error(error.message);
    if (!data || (verifyCount && count == null)) throw new Error("Resposta incompleta do banco.");
    if (count != null) {
      expected ??= count;
      if (rows.length + count !== expected)
        throw new Error("Os registros mudaram durante a leitura. Tente novamente.");
    }
    for (const row of data) {
      if (!row.id || (cursor && row.id <= cursor))
        throw new Error("Página repetida ou fora de ordem.");
      rows.push(row);
      cursor = row.id;
    }
    if (expected !== undefined && rows.length > expected) throw new Error("Contagem divergente.");
    if (rows.length === expected) return rows;
    if (!data.length) {
      if (expected !== undefined) throw new Error("A consulta retornou dados incompletos.");
      return rows;
    }
    if (expected === undefined && data.length < 1000) return rows;
  }
}

// For timelines ordered by date and a unique tie-breaker, advance by the
// response length, even when the API enforces a smaller page size.
export async function readOrderedPages<Row>(
  page: (start: number, end: number) => PromiseLike<Page<Row>>,
) {
  const rows: Row[] = [];
  let total: number | undefined;
  for (;;) {
    const { data, error, count } = await page(rows.length, rows.length + 999);
    if (error) throw new Error(error.message);
    if (!data) throw new Error("Resposta incompleta do banco.");
    if (count != null) {
      total ??= count;
      if (total !== count) throw new Error("Os dados mudaram durante a leitura. Tente novamente.");
    }
    rows.push(...data);
    if (total === rows.length || (total === undefined && data.length < 1000)) return rows;
    if (!data.length || (total !== undefined && rows.length > total))
      throw new Error("Contagem divergente.");
  }
}
