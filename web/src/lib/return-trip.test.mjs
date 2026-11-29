// Run: npm test (from web/). Transpiles return-trip.ts with the project's own `typescript` and imports it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const src = readFileSync(new URL("./return-trip.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const lib = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

test("distance reads as km in both languages, and says so when unknown", () => {
  assert.equal(lib.kmText(0.34, false), "0.3 km");
  assert.equal(lib.kmText(0.34, true), "0,3 km");
  assert.equal(lib.kmText(12, true), "12,0 km");
  assert.equal(lib.kmText(0.04, false), "< 0.1 km");
  assert.equal(lib.kmText(null, false), "—");
  assert.equal(lib.kmText(undefined, true), "—");
});

test("shift, bag and last seen in both languages", () => {
  assert.equal(lib.shiftText("on", false), "On shift");
  assert.equal(lib.shiftText("on", true), "En service");
  assert.equal(lib.shiftText("break", true), "En pause");
  assert.equal(lib.shiftText("off", false), "Off shift");
  assert.equal(lib.shiftText(undefined, false), "—");
  assert.equal(lib.bagText({ bag: "7/12" }), "7/12");
  assert.equal(lib.bagText({ bagLoad: 3, bagCapacity: 40 }), "3/40");
  assert.equal(lib.bagText({}), "—");
  assert.equal(lib.seenText(null, false), "never");
  assert.equal(lib.seenText(null, true), "jamais");
  assert.equal(lib.seenText(20, false), "just now");
  assert.equal(lib.seenText(240, false), "4 min ago");
  assert.equal(lib.seenText(240, true), "il y a 4 min");
  assert.equal(lib.seenText(7200, false), "2 h ago");
});

test("the bag is ok with room, tight at three quarters, full at capacity", () => {
  assert.equal(lib.bagState(3, 12), "ok");
  assert.equal(lib.bagState(9, 12), "tight");
  assert.equal(lib.bagState(12, 12), "full");
  assert.equal(lib.bagState(14, 12), "full");
  assert.equal(lib.bagState(undefined, 12), "unknown");
});

test("riders sort nearest first, those with no distance last, ties by name; the input is untouched", () => {
  const riders = [{ name: "Zed", distanceKm: 2 }, { name: "Ann", distanceKm: null }, { name: "Bea", distanceKm: 0.4 }, { name: "Abe", distanceKm: 2 }, { name: "Cy" }];
  assert.deepEqual(lib.sortNearest(riders).map((r) => r.name), ["Bea", "Abe", "Zed", "Ann", "Cy"]);
  assert.equal(riders[0].name, "Zed");
  assert.equal(lib.hasDistances(riders), true);
  assert.equal(lib.hasDistances([{ distanceKm: null }, {}]), false);
});

test("ready-since and box counts, both languages", () => {
  const now = Date.parse("2026-11-02T10:00:00Z");
  assert.equal(lib.readySince("2026-11-02T09:48:00Z", false, now), "Ready 12 min ago");
  assert.equal(lib.readySince("2026-11-02T09:48:00Z", true, now), "Prêt depuis 12 min");
  assert.equal(lib.readySince("2026-11-02T07:00:00Z", false, now), "Ready 3 h ago");
  assert.equal(lib.readySince("2026-11-02T10:00:00Z", false, now), "Ready just now");
  assert.equal(lib.readySince(null, true, now), "Prêt");
  assert.equal(lib.boxesText(1, false), "1 box");
  assert.equal(lib.boxesText(3, false), "3 boxes");
  assert.equal(lib.boxesText(3, true), "3 colis");
  assert.equal(lib.boxesText(0, false), "1 box");
});

test("the note under the suggestions says whether the pickups are added automatically", () => {
  assert.match(lib.ruleNote({ rule: "near_rider", autoAssign: true, radiusKm: 3 }, false), /added automatically/);
  assert.match(lib.ruleNote({ rule: "near_rider", autoAssign: true, radiusKm: 3 }, true), /ajoutés automatiquement/);
  assert.match(lib.ruleNote({ rule: "least_busy", autoAssign: true, radiusKm: 1.5 }, false), /within 1.5 km.*Nothing is assigned until you decide/);
  assert.match(lib.ruleNote({ rule: "near_rider", autoAssign: false, radiusKm: 3 }, true), /Rien n'est assigné/);
});
