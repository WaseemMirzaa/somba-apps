import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const src = readFileSync(new URL("./csv-toast.ts", import.meta.url), "utf8");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const lib = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);

test("the CSV toast speaks the page's language, whole or cut", () => {
  assert.equal(lib.csvDownloadedText(false, { rows: 10 }), "CSV downloaded");
  assert.equal(lib.csvDownloadedText(true, { rows: 10 }), "Export CSV téléchargé");
  assert.equal(lib.csvDownloadedText(false, { rows: 5000, truncated: true }), "CSV downloaded (first 5000 rows)");
  assert.equal(lib.csvDownloadedText(true, { rows: 5000, truncated: true }), "Export CSV téléchargé (5000 premières lignes)");
});

test("the R6 CSV exports use it and carry no English-only toast", () => {
  for (const f of ["../components/warehouse/rider-trace-card.tsx", "../components/rider-pay/rider-pay-panel.tsx"]) {
    const code = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.match(code, /csvDownloadedText\(fr, res\)/, f);
    assert.doesNotMatch(code, /toast\([^)]*"CSV downloaded"/, f);
  }
});
