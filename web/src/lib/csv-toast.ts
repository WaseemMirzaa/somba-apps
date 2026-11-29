/**
 * The toast after a CSV download, in the page's language (rider trace history, rider pay). Pure: no imports, so `npm test` loads it alone.
 * `truncated` = the server cut the file at its row limit and `rows` is how many it kept.
 */
export function csvDownloadedText(fr: boolean, res: { rows: number; truncated?: boolean }): string {
  if (res.truncated) return fr ? `Export CSV téléchargé (${res.rows} premières lignes)` : `CSV downloaded (first ${res.rows} rows)`;
  return fr ? "Export CSV téléchargé" : "CSV downloaded";
}
