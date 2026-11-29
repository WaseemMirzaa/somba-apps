// Run: npm test (from web/). Transpiles trace.ts with the project's own `typescript` and imports it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const src = readFileSync(new URL("./trace.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const m = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

const row = (o = {}) => ({ id: "r1", taskId: "t1", orderId: "o1", orderReference: "KOM-1", kind: "delivery", type: "picked_up", at: "2026-11-29T10:00:00.000Z", riderId: "u1", riderName: "Jean", actorId: "u1", actorRole: "rider", actorName: "Jean", hubId: "h1", lat: null, lng: null, parcelCount: 1, parcelIds: [], reason: null, backfilled: false, nextRiderId: null, nextRiderName: null, ...o });

test("every event type has an English and a French label", () => {
  for (const t of ["assigned", "unassigned", "picked_up", "in_transit", "delivered", "failed", "scanned_in", "voided", "returned"]) {
    assert.notEqual(m.traceLabel(t, false), t);
    assert.notEqual(m.traceLabel(t, true), m.traceLabel(t, false));
  }
  assert.equal(m.traceLabel("something_new", false), "something new");
});

test("who did it: the name, else the role, else nothing", () => {
  assert.equal(m.actorText({ actorName: "Marie", actorRole: "warehouse_staff" }, false), "Marie");
  assert.equal(m.actorText({ actorName: null, actorRole: "system" }, true), "Automatique");
  assert.equal(m.actorText({ actorName: null, actorRole: "admin_operations" }, false), "Operations");
  assert.equal(m.actorText({ actorName: null, actorRole: null }, false), "");
});

test("the sentences the server writes are translated; what a rider typed is kept", () => {
  assert.equal(m.reasonText("Order cancelled", true), "Commande annulée");
  assert.equal(m.reasonText("Parcel missing from run TR-0042.", true), "Colis manquant dans la tournée TR-0042");
  assert.equal(m.reasonText("Parcel missing from run TR-0042.", false), "Parcel missing from run TR-0042");
  assert.equal(m.reasonText("Customer not reachable", true), "Customer not reachable");
  assert.equal(m.reasonText(null, true), "");
});

test("a map link only when a position is known", () => {
  assert.equal(m.placeLink(-4.3, 15.3), "https://www.google.com/maps/search/?api=1&query=-4.3,15.3");
  assert.equal(m.placeLink(null, 15.3), null);
  assert.equal(m.placeLink(undefined, undefined), null);
  assert.equal(m.placeLink(Number.NaN, 1), null);
});

test("parcels: a leg with no label counts 1", () => {
  assert.equal(m.parcelsText(0, false), "1 parcel");
  assert.equal(m.parcelsText(3, false), "3 parcels");
  assert.equal(m.parcelsText(2, true), "2 colis");
});

test("the detail line names the rider, who acted, the reason and whether the row was rebuilt", () => {
  assert.equal(m.traceDetail(row(), false), "Rider: Jean");
  assert.equal(m.traceDetail(row({ type: "assigned", actorName: "Marie", actorRole: "warehouse_staff" }), true), "Livreur: Jean · par Marie");
  assert.equal(m.traceDetail(row({ type: "unassigned", actorName: "Marie", nextRiderName: "Paul" }), false), "Jean → Paul · by Marie");
  assert.equal(m.traceDetail(row({ type: "failed", reason: "Customer not reachable" }), false), "Rider: Jean · Customer not reachable");
  assert.equal(m.traceDetail(row({ type: "voided", riderName: null, riderId: null, actorId: null, actorName: null, actorRole: "system", reason: "Refunded" }), true), "par Automatique · Remboursée");
  assert.equal(m.traceDetail(row({ backfilled: true, actorName: null, actorRole: null }), true), "Livreur: Jean · reconstitué");
});

test("pages join without repeating a row", () => {
  const a = [row({ id: "1" }), row({ id: "2" })];
  assert.deepEqual(m.mergeRows(a, [row({ id: "2" }), row({ id: "3" })]).map((r) => r.id), ["1", "2", "3"]);
});

test("who may read what", () => {
  assert.equal(m.mayReadTrace("warehouse_staff"), true);
  assert.equal(m.mayReadTrace("admin_support"), false);
  assert.equal(m.mayReadTrace("seller"), false);
  assert.equal(m.mayReadRiderTrace("admin", null), true);
  assert.equal(m.mayReadRiderTrace("admin_marketing", null), false);
  assert.equal(m.mayReadRiderTrace("warehouse_staff", "operator"), false);
  assert.equal(m.mayReadRiderTrace("warehouse_staff", "supervisor"), true);
  assert.equal(m.mayReadRiderTrace("rider", "manager"), false);
});

test("period inputs are calendar days in the viewer's zone", () => {
  assert.equal(m.dayInputValue(0, new Date(2026, 10, 29, 23, 30)), "2026-11-29");
  assert.equal(m.dayInputValue(7, new Date(2026, 10, 29)), "2026-11-22");
  assert.equal(m.dayInputValue(30, new Date(2026, 0, 5)), "2025-12-06");
});

test("last seen reads as a time ago, and a dash when never", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  assert.equal(m.lastSeenText(null, false, now), "—");
  assert.equal(m.lastSeenText("garbage", false, now), "—");
  assert.equal(m.lastSeenText("2026-11-29T11:59:50Z", false, now), "just now");
  assert.equal(m.lastSeenText("2026-11-29T11:55:00Z", false, now), "5 min ago");
  assert.equal(m.lastSeenText("2026-11-29T09:00:00Z", true, now), "il y a 3 h");
  assert.equal(m.lastSeenText("2026-11-27T12:00:00Z", true, now), "il y a 2 j");
});
