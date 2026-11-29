// Run: npm test (from web/). Transpiles rider-pay.ts with the project's own `typescript` and imports it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const src = readFileSync(new URL("./rider-pay.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const m = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

test("every pay status has an English and a French label and a colour", () => {
  for (const s of ["pending", "approved", "sending", "paid", "voided", "mixed"]) {
    assert.notEqual(m.payStatusLabel(s, false), s);
    assert.notEqual(m.payStatusLabel(s, true), m.payStatusLabel(s, false));
  }
  assert.equal(m.payStatusLabel("paid", true), "Payé");
  assert.equal(m.payStatusVariant("paid"), "success");
  assert.equal(m.payStatusVariant("pending"), "warning");
  assert.equal(m.payStatusVariant("voided"), "danger");
});

test("who may manage and who may read rider pay", () => {
  assert.equal(m.mayManagePay("admin"), true);
  assert.equal(m.mayManagePay("admin_finance"), true);
  for (const r of ["admin_operations", "admin_support", "warehouse_staff", "rider", "customer", "seller", null, undefined]) assert.equal(m.mayManagePay(r), false);
  assert.equal(m.mayReadPay("admin_finance"), true);
  assert.equal(m.mayReadPay("warehouse_staff", "manager"), true);
  assert.equal(m.mayReadPay("warehouse_staff", "supervisor"), false);
  assert.equal(m.mayReadPay("warehouse_staff", "operator"), false);
  assert.equal(m.mayReadPay("admin_operations", "manager"), false);
  assert.equal(m.mayReadPay("rider", "manager"), false);
});

test("a period is named by its Monday and its Sunday", () => {
  assert.equal(m.periodLabel({ key: "2026-11-23" }, false), "23 Nov – 29 Nov 2026");
  assert.match(m.periodLabel({ key: "2026-11-23" }, true), /^23 nov\.? – 29 nov\.? 2026$/);
  assert.equal(m.periodLabel({ key: "oops" }, false), "oops");
});

test("money reads the way the language writes it", () => {
  assert.equal(m.usd(1.5, false), "$1.50");
  assert.match(m.usd(1.5, true), /^1,50\s\$(US)?$/);
  assert.equal(m.usd(0, false), "$0.00");
  assert.equal(m.usd(null, false), "—");
});

test("a rate box: empty clears, 0 to 100 with two decimals, a comma works", () => {
  assert.deepEqual(m.rateInput("", false), { value: null, problem: null });
  assert.equal(m.rateInput("", false, false).problem, "Enter an amount.");
  assert.equal(m.rateInput("", true, false).problem, "Saisissez un montant.");
  assert.deepEqual(m.rateInput("0,25", false), { value: 0.25, problem: null });
  assert.deepEqual(m.rateInput("0", false), { value: 0, problem: null });
  assert.deepEqual(m.rateInput("100", false), { value: 100, problem: null });
  assert.equal(m.rateInput("100.5", false).problem, "An amount from 0 to 100.");
  assert.equal(m.rateInput("-1", true).problem, "Un montant de 0 à 100.");
  assert.equal(m.rateInput("abc", false).problem, "An amount from 0 to 100.");
  assert.equal(m.rateInput("0.123", false).problem, "At most two decimals.");
  assert.equal(m.rateInput("0.123", true).problem, "Deux décimales au maximum.");
  assert.equal(m.rateText(0.4), "0.40");
  assert.equal(m.rateText(0.5), "0.50");
  assert.equal(m.rateText(1), "1.00");
  assert.equal(m.rateText(null), "");
  assert.equal(m.rateSettingText("0.5"), "0.50");
  assert.equal(m.rateSettingText("1"), "1.00");
  assert.equal(m.rateSettingText(undefined), "");
  assert.equal(m.rateSettingText("abc"), "");
  // what is typed is still accepted and saved as a number, with a comma or without trailing zeros
  assert.deepEqual(m.rateInput("0,5", true), { value: 0.5, problem: null });
  assert.deepEqual(m.rateInput("1", true), { value: 1, problem: null });
  assert.equal(m.sameRate("0.5", "0.50"), true);
  assert.equal(m.sameRate("0,5", "0.50"), true);
  assert.equal(m.sameRate("", ""), true);
  assert.equal(m.sameRate("", "0.00"), false);
  assert.equal(m.sameRate("0.6", "0.50"), false);
});

test("lines of the next page are appended without repeats; a void needs a reason, a payment a reference", () => {
  const l = (id) => ({ id });
  assert.deepEqual(m.mergeLines([l("a"), l("b")], [l("b"), l("c")]).map((x) => x.id), ["a", "b", "c"]);
  assert.equal(m.voidReasonOk("  "), false);
  assert.equal(m.voidReasonOk("no"), false);
  assert.equal(m.voidReasonOk("Wrong box"), true);
  assert.equal(m.payRefOk("x"), false);
  assert.equal(m.payRefOk("MP"), true);
});

test("every leg kind a pay line can carry has a French label", () => {
  for (const k of ["pickup", "delivery", "express", "return_pickup", "return_to_seller", "replacement_delivery"]) assert.ok(m.payLegLabel(k, true).length > 0 && !m.payLegLabel(k, true).includes("_"));
  assert.equal(m.payLegLabel("delivery", true), "Livraison");
  assert.equal(m.payLegLabel("new_kind", false), "new kind");
  assert.equal(m.payBasisLabel("pickup", true), "Collecte");
});

test("payout statuses, adjustments and the clawback reason speak both languages", () => {
  for (const s of ["requested", "sending", "paid", "failed"]) assert.notEqual(m.payoutStatusLabel(s, true), m.payoutStatusLabel(s, false));
  assert.equal(m.payoutStatusLabel("paid", false), "Paid by mobile money");
  assert.equal(m.payoutStatusVariant("failed"), "danger");
  assert.equal(m.payStatusLabel("sending", false), "Sending…");
  assert.equal(m.isAdjustment({ adjustsId: "x" }), true);
  assert.equal(m.isAdjustment({ adjustsId: null }), false);
  assert.equal(m.isAdjustment({}), false);
  assert.equal(m.reasonLabel("Delivery not received (dispute DSP-7)", true), "Livraison non reçue (litige DSP-7)");
  assert.equal(m.reasonLabel("Delivery not received (dispute DSP-7)", false), "Delivery not received (dispute DSP-7)");
  assert.equal(m.reasonLabel(null, true), "");
});

test("the payout number is validated like the server does (DRC mobile, E.164)", () => {
  for (const ok of ["0812345678", "+243 81 234 5678", "243812345678", "00243812345678", "812345678"]) assert.equal(m.normalizeDrcPhone(ok), "+243812345678", ok);
  for (const bad of ["", "abc", "12345", "+33 6 12 34 56 78", "0712345678", "+243 8123 456789"]) assert.equal(m.normalizeDrcPhone(bad), null, bad);
});

test("why Pay by mobile money is disabled: pawaPay first (the server's text), then no number, then nothing approved", () => {
  const off = { connected: false, reason: "pawaPay is not connected. Pay by hand and mark the lines paid." };
  const on = { connected: true, reason: null };
  assert.equal(m.payoutBlock({ approvedUsd: 5, hasPayoutAccount: true }, off, false), off.reason);
  assert.match(m.payoutBlock({ approvedUsd: 5, hasPayoutAccount: true }, off, true), /pawaPay n'est pas connecté/);
  assert.match(m.payoutBlock({ approvedUsd: 5, hasPayoutAccount: false }, on, false), /no payout number/);
  assert.match(m.payoutBlock({ approvedUsd: 0, hasPayoutAccount: true }, on, false), /No approved lines/);
  assert.equal(m.payoutBlock({ approvedUsd: 5, hasPayoutAccount: true }, on, false), null);
  assert.equal(m.payoutBlock({ approvedUsd: 5, hasPayoutAccount: true }, undefined, false), null); // an older API: the server decides
});
