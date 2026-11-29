// Run: npm test (from web/). The rider pay screens: who reaches them (menu and access check), that every event they ask for is served by
// the API, and that the pages speak French and show errors. docs/contracts/rider-incentives.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const load = async (file) => {
  let { outputText } = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
  const icons = /import \{([^}]*)\} from "lucide-react";/.exec(outputText)[1].split(",").map((s) => s.trim()).filter(Boolean);
  outputText = outputText.replace(/import \{[^}]*\} from "lucide-react";/, `const ${icons.map((i) => `${i} = null`).join(", ")};`).replace(/import [^;]*"@\/lib\/admin-entities";/, "");
  return import(`data:text/javascript,${encodeURIComponent(outputText)}`);
};
const admin = await load("./admin-access.ts");
const wh = await load("./warehouse-access.ts");

const gateway = read("../../../api/src/incentives/incentives.gateway.ts");
const realtime = read("../../../api/src/realtime/realtime.gateway.ts");
const panel = read("../components/rider-pay/rider-pay-panel.tsx");
const dialogs = read("../components/rider-pay/rider-payout-dialogs.tsx");
const card = read("../components/rider-pay/rider-incentives-card.tsx");
const rates = read("../components/warehouse/hub-incentive-rates.tsx");
const adminPage = read("../app/admin/rider-pay/page.tsx");
const whPage = read("../app/warehouse/rider-pay/page.tsx");
const settings = read("../app/admin/settings/page.tsx");
const whSettings = read("../app/warehouse/settings/page.tsx");

const hrefs = (dept) => admin.getAdminSections(dept).flatMap((s) => s.items.map((i) => i.href));

test("the Super Admin and Finance reach rider pay and have it in the menu; no other department does", () => {
  for (const d of ["super", "finance"]) {
    assert.equal(admin.canAdminAccess(d, "/admin/rider-pay"), true, d);
    assert.ok(hrefs(d).includes("/admin/rider-pay"), `${d} menu`);
  }
  for (const d of ["operations", "warehouse", "moderation", "marketing", "support"]) {
    assert.equal(admin.canAdminAccess(d, "/admin/rider-pay"), false, d);
    assert.ok(!hrefs(d).includes("/admin/rider-pay"), `${d} menu`);
  }
  assert.equal(admin.getAdminHome("finance"), "/admin/finance"); // the landing page did not move
});

test("only a warehouse manager reaches the read-only rider pay page", () => {
  assert.equal(wh.canWarehouseAccess("manager", "/warehouse/rider-pay"), true);
  assert.equal(wh.canWarehouseAccess("supervisor", "/warehouse/rider-pay"), false);
  assert.equal(wh.canWarehouseAccess("operator", "/warehouse/rider-pay"), false);
  assert.ok(wh.getWarehouseNav("manager").some((i) => i.href === "/warehouse/rider-pay"));
  assert.ok(!wh.getWarehouseNav("supervisor").some((i) => i.href === "/warehouse/rider-pay"));
});

test("every event the pages ask for is served by the API", () => {
  const served = [...gateway.matchAll(/@SubscribeMessage\('([^']+)'\)/g)].map((m) => m[1]);
  const asked = [...(panel + dialogs + card + rates).matchAll(/"(riderPay:[A-Za-z]+)"/g)].map((m) => m[1]).filter((e) => e !== "riderPay:updated");
  assert.deepEqual([...new Set(asked)].sort(), ["riderPay:approve", "riderPay:export", "riderPay:hubRates", "riderPay:list", "riderPay:markPaid", "riderPay:payMobileMoney", "riderPay:payoutAccount", "riderPay:payouts", "riderPay:setHubRate", "riderPay:setPayoutAccount", "riderPay:void"]);
  for (const ev of asked) assert.ok(served.includes(ev), `${ev} is not served`);
  assert.match(realtime, /@SubscribeMessage\('rider:earnings'\)/);
});

test("the pages show errors, follow the live push, speak French and put a reference on every payment and a reason on every void", () => {
  for (const src of [panel, card]) assert.match(src, /errMsg\(e\)/);
  assert.match(panel, /"riderPay:updated"/);
  assert.match(panel, /payRefOk\(reference\)/);
  assert.match(panel, /voidReasonOk\(reason\)/);
  assert.match(panel, /Exporter en CSV/);
  assert.match(panel, /Lecture seule : la finance approuve, paie et annule\./);
  assert.match(card, /Primes des livreurs/);
  assert.match(rates, /Lecture seule : la finance fixe les tarifs, approuve et paie\./);
});

test("the rider pay page is Finance's: the write controls follow what the server says (canManage), the warehouse page is read only", () => {
  assert.match(panel, /const manage = !!data\?\.canManage && !readOnly/);
  assert.match(adminPage, /<RiderPayPanel \/>/);
  assert.match(adminPage, /<RiderIncentivesCard \/>/);
  assert.match(whPage, /<RiderPayPanel readOnly \/>/);
  assert.doesNotMatch(whPage, /RiderIncentivesCard/);
});

test("Settings carries the Rider incentives card, and the warehouse settings show the warehouse's rates read only", () => {
  assert.match(settings, /<RiderIncentivesCard \/>/);
  assert.match(whSettings, /<HubIncentiveRates \/>/);
  assert.doesNotMatch(rates, /setHubRate|settings:set"|hubSettings:update"/);
});

test("Pay by mobile money: per rider, with a confirmation, disabled with the server's text when pawaPay is not connected; the number is masked in the table", () => {
  assert.match(panel, /data-testid="pay-mobile-money"/);
  assert.match(panel, /payoutBlock\(row, data\.mobileMoney, fr\)/);
  assert.match(panel, /<PayMobileMoneyModal/);
  assert.match(dialogs, /riderPay:payMobileMoney", \{ riderId: rider\.riderId, periodStart: periodKey \}/);
  assert.match(dialogs, /rider\.payoutPhoneMasked/);
  assert.match(dialogs, /Payer par mobile money/);
  assert.match(panel, /payoutPhoneMasked/);
  // the table shows the payout number and the payout state to finance only
  assert.match(panel, /\.\.\.\(manage\s*\? \[/);
  assert.doesNotMatch(whPage, /payout/i);
});

test("the full number is read only inside the finance edit dialog; adjustments and sending lines are shown", () => {
  assert.doesNotMatch(panel, /riderPay:payoutAccount/);
  assert.match(dialogs, /riderPay:payoutAccount/);
  assert.match(panel, /isAdjustment\(l\)/);
  assert.match(panel, /Ajustement/);
  assert.match(panel, /l\.status !== "sending"/);
});
