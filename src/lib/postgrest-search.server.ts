/**
 * Sanitizes free-text user search terms before interpolating into a PostgREST
 * `.or()` filter expression so filter delimiters cannot alter query logic.
 */
export function sanitizePostgrestSearchTerm(term: string): string {
  return term
    .replace(/[,()*%_"\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}
