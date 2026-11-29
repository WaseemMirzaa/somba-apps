// Run: npm test (from web/). The return-trip screens (docs/contracts/return-trip-pickups.md): they ask for events the API really
// serves, assign with the existing event (the warehouse decides, the rider never claims), hide the suggestions from operators, show
// the rider's shift, bag, distance and last seen, and speak French.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const lib = read("./warehouse-ops.ts");
const gateway = read("../../../api/src/logistics/warehouse-ops.gateway.ts");
const logisticsGateway = read("../../../api/src/logistics/logistics.gateway.ts");
const panel = read("../components/warehouse/suggested-pickups.tsx");
const modal = read("../components/warehouse/assign-rider-modal.tsx");
const ridersPage = read("../app/warehouse/riders/page.tsx");
const riderPage = read("../app/warehouse/riders/[id]/page.tsx");
const desk = read("../app/warehouse/desk/page.tsx");
const settingsCard = read("../components/warehouse/hub-ops-settings.tsx");

test("the suggestions hook asks for an event the API serves, and listens for the pushes that change them", () => {
  const served = [...gateway.matchAll(/@SubscribeMessage\('([^']+)'\)/g)].map((m) => m[1]);
  assert.match(lib, /"warehouse:pickupSuggestions"/);
  assert.ok(served.includes("warehouse:pickupSuggestions"));
  assert.match(lib, /push: \[[^\]]*"task:updated"[^\]]*"pickupSuggestions:changed"/);
});

test("one click assigns with the existing assign event, and answers every outcome with a message", () => {
  assert.match(panel, /deskActions\.assign\(taskId, rId\)/);
  assert.match(logisticsGateway, /@SubscribeMessage\('logistics:assign'\)/);
  assert.match(panel, /toast\(fr \? `\$\{ref\} confié à \$\{name\}` : `\$\{ref\} given to \$\{name\}`\)/);
  assert.match(panel, /toast\(errorMessage\(e\), "error"\)/);
  assert.match(panel, /disabled=\{busyTask !== null\}/);
});

test("the suggestions are for people who assign: hidden from operators, and from an admin who has not picked a warehouse", () => {
  assert.match(panel, /const allowed = canAssign \|\| isAdmin;/);
  assert.match(panel, /if \(!allowed\) return null;/);
  assert.match(panel, /if \(isAdmin && !effectiveHubId && !riderId\) return null;/);
  assert.match(panel, /enabled: allowed/);
});

test("the Riders page, the Desk pickup tab and a rider's page show the suggestions", () => {
  assert.match(ridersPage, /<SuggestedPickups \/>/);
  assert.match(desk, /<SuggestedPickups compact \/>/);
  assert.match(riderPage, /<SuggestedPickups riderId=\{rider\.id\} compact \/>/);
});

test("the Riders page and the assign modal show shift, bag, distance and last seen, in both languages", () => {
  assert.match(ridersPage, /label: fr \? "Service" : "Shift"/);
  assert.match(ridersPage, /label: fr \? "Sac" : "Bag"/);
  assert.match(modal, /shiftText\(rider\.shift, fr\)/);
  assert.match(modal, /bagText\(rider\)/);
  assert.match(modal, /kmText\(rider\.distanceKm, fr\)/);
  assert.match(modal, /seenText\(rider\.lastSeenSeconds, fr\)/);
  assert.match(modal, /Tri : les plus proches d'abord/);
  assert.match(modal, /Sorted: nearest first/);
  assert.match(modal, /Son sac est plein/);
  assert.match(modal, /Their bag is full/);
});

test("the settings card lets a manager pick the rule, the radius and the bag sizes, and says what each rule does", () => {
  assert.match(settingsCard, /AUTO_ASSIGN_RULES\.map/);
  assert.match(settingsCard, /form\.autoAssignRule/);
  assert.match(settingsCard, /returnTripRadiusKm/);
  assert.match(settingsCard, /BAG_VEHICLES\.map/);
  assert.match(settingsCard, /Retours de tournée/);
  assert.match(settingsCard, /Return trips/);
  assert.doesNotMatch(settingsCard, /value="least_busy" disabled/);
});

test("nothing in these screens asks the rider to claim a task or shows pay", () => {
  for (const [name, src] of Object.entries({ panel, modal, settingsCard })) {
    assert.doesNotMatch(src, /delivery:accept|claim|\bpay\b|salary|salaire|incentive|rémunération/i, name);
  }
});

test("the new server sentences have their French on the web", () => {
  const errors = read("./api-errors.ts");
  assert.match(errors, /Return-trip radius \(km\) must be a number between 0\.5 and 50\./);
  assert.match(errors, /Bag capacity must be a whole number between 1 and 1000\./);
  assert.match(errors, /Bag capacity must give a number of parcels per vehicle type\./);
  assert.match(errors, /Bag capacity: unknown vehicle type/);
});
