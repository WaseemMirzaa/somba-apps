# Return-trip pickups contract

Owner: R6 / T3. The warehouse web (assign modal, Riders page, Desk, Settings), the rider app (Deliveries list, round map, bag) and the
workstreams around them code against this file. Same conventions as the other contracts: Socket.IO events on the one authenticated socket,
ack `{ ok: true, data }` or `{ ok: false, error }`, stable English error texts (French in `common/error-fr-*` and `web/src/lib/api-errors.ts`).

**The promise it keeps.** The riders ride bikes with box bags. After a round of deliveries a rider should collect ready orders from sellers
near where they are instead of riding back empty. **The warehouse assigns** (a person at the desk, or its auto-assignment rule): the rider never
claims anything from a pool, and **chooses any route**. Nothing here enforces an order of stops.

## 1. Settings (per warehouse, `hub_ops_settings`, migration `1793630000001-ReturnTripSettings`)

| Field | Meaning | Default | Validation |
|---|---|---|---|
| `autoAssignRule` | `least_busy` or `near_rider` | `least_busy` | one of the two |
| `returnTripRadiusKm` | how near a ready pickup must be to a rider | 3 | number, 0.5..50 |
| `bagCapacity` | boxes a rider's bag holds, by vehicle type | bicycle 12, scooter 12, motorbike 12, car 40, van 200, truck 200, other 12 | each a whole number 1..1000; a patch may name only some types; unknown type refused |

A rider with no vehicle record (or no type on it) carries **12**. `hubSettings:get` / `hubSettings:update` carry the three fields (same permissions and
audit as the rest: manager of the hub, `admin`, `admin_operations`). The audit line names each changed field (`returnTripRadiusKm 3 -> 5`).

## 2. The bag

**Rider load = open boxes**: the distinct live parcel labels (`parcels`, same cargo rule as the scan checklist) over the rider's legs in
`assigned`, `picked_up` or `in_transit`, plus **1 for every such leg that carries no label**. The orders of one label set each have a leg but share
the boxes, so a code counts once. A leg's own boxes = its labels, or 1. `ReturnTripService.codesOf` / `boxesOf` / `bagOf` (`api/src/logistics/return-trip.service.ts`),
pure rules in `return-trip-rules.ts` (`bagLoad`, `bagCapacityOf`, ...).

## 3. The rule `near_rider` (`LogisticsService.autoAssign`)

Applies when the warehouse has `autoAssign` on, is open, and the leg is a `pickup` or a `return_pickup` that no run holds.

1. A seller `pickup` waits for `readyAt` (the seller's "Package Ready"); `orders:sellerReady` / `markSellerReady` gives it out then. A `return_pickup` has no
   seller to wait for. (Under `least_busy` nothing changed: a pickup is still assigned when made. Express always waited for `readyAt`.)
2. Candidates: active riders of the warehouse whose shift is `on` (not off, not on a break; an open shift older than 16 h counts as off) and whose bag
   has room (`load + boxes <= capacity`).
3. Distance (haversine) from where the leg is collected (the seller's pin `sellers.pickupLat/pickupLng`; the customer's address pin for a return) to
   **the nearer of** the rider's fresh last position (`users.lastLat/lastLng/lastPositionAt`, at most 30 minutes old, see `rider-trace.md` section 2)
   **and** their last stop: the stop of the open leg they were given or moved most recently that has a map pin (where a delivery ends; the seller for a pickup not
   yet collected; the warehouse for a collected one). A stale position is ignored, a rider with neither is not a candidate.
4. The nearest within the radius wins (ties: fewer open legs, then name, then id).
5. Nobody qualifies: **fall back to `least_busy`**, among the riders whose bag has room for the leg (a bag is never filled past capacity; when every bag is full
   the pickup stays unassigned for the desk). The fallback does not need a shift (as before).

Express (`kind express`), `transfer` / `return_transfer`, `delivery`, `return_to_seller` and `replacement_delivery` always keep `least_busy`.

### 3a. The bag is never overfilled by auto-assignment (R7 / F2)

Bag capacity applies to **every** auto-assigned leg that carries boxes: `return_to_seller`, `replacement_delivery`, `delivery`, `pickup`, `return_pickup`, `express`
(no kind is exempt), under both rules, on every path: `autoAssign`, `autoAssignWaiting` (the sweep), `markSellerReady`, the return-trip trigger
(`onRiderFinished`) and sweep (`returnTripSweep`) and `giveSiblings` when the siblings are given automatically. One shared check decides:
`ReturnTripService.withRoomFor(legs, candidates, ops)` keeps the riders whose bag (`bagLoad` of their open legs plus `legs`, labels counted once) stays within
capacity. When nobody has room the leg stays **unassigned for the desk**, with no error and no notice. `near_rider` ranks only among riders with room;
`least_busy` picks the least busy among them.

**Siblings stay together.** The leg and its same-kind sibling legs (same label set) are checked together. If they would overflow a rider's bag the
rider is not chosen; if no rider can take the whole group none of it is given automatically (the desk gives them). A return trip never adds a pickup whose group would not fit.

**Manual assignment by staff is unchanged**: the assign modal shows the bag and warns, but never blocks, and may take a bag over capacity.
Old demo riders already over capacity are not rebalanced.

Assignment goes through `giveTo` (+ `giveSiblings` for the same-kind legs of the sibling orders): claimed atomically (`onlyUnassigned`), audited as
"Auto-assignment", and written to the trace ledger (`TraceService.handover`, actor `system:auto-assign`).

## 4. The trigger: a rider is free

`LogisticsService.onRiderFinished(riderId, task)` runs after a rider's move to `delivered`, and after a `failed` attempt, of a customer-bound leg
(`delivery`, `express`, `replacement_delivery`) once they have **no open customer leg left**. It tells the warehouse room `pickupSuggestions:changed {riderId}` and:

- **`near_rider` on** (`autoAssign` on, rule `near_rider`, warehouse open): the ready unassigned pickups within the radius of where the rider is (their
  fresh position, else the stop they just finished) are given to the rider, nearest first, while the bag has room; each by `giveTo` + siblings, with no
  per-leg notice and **one** rider notice for the batch (section 6). A pickup someone took meanwhile is skipped (the claim is atomic); a second call finds nothing left.
- otherwise: nothing is assigned. The pickups show on the desk as suggestions.

It never throws and never blocks the rider's own move.

The **warehouse sweep** (`WarehouseOpsJob`, every 5 minutes, or `warehouseOps:runNow`) has a step `return_trip` (`only` may list it: `'aged' | 'assign' | 'split' | 'return_trip'`, result
`{ aged, autoAssigned, split, returnTrip }`). It runs **before** `assign`: for each warehouse on `near_rider`, riders on shift get the ready pickups near them that fit
(the rider-centred twin of section 3), then `assign` gives whatever is left to the least busy rider. Idempotent.

## 5. Reading

### `warehouse:pickupSuggestions { riderId?, hubId?, asOf? }` (supervisor or manager of the warehouse, `admin`, `admin_operations`)

Answer `{ hubId, radiusKm, rule, autoAssign, riders: [ { riderId, riderName, shift: 'on'|'break'|'off', bagLoad, bagCapacity, bag: '7/12', lastSeenSeconds, pickups: [
{ taskId, orderReference, kind, km, from: 'position'|'last_stop', boxes, sellerId, sellerName, address, customerName, area, readyAt, createdAt } ] } ] }`. For a `return_pickup`, `address` is the customer's address as readable text (street lines, commune, city: the text the task view shows; never the JSON, the phone or the pin), `customerName` and `area` (commune, else city) say who and where, and `readyAt` is null: the desk shows `createdAt` as when it became ready. Seller pickups keep the seller's address and send `customerName`/`area` null. Riders on shift with something
near and room in their bag, sorted nearest first (a `riderId` always returns that rider, with an empty list when nothing is near). A pickup is suggested
when it is `pickup` (ready) or `return_pickup`, `unassigned`, in no run, in the rider's warehouse, within the radius, and fits in the bag counting what was already offered.
Nothing is assigned by reading it: the desk assigns with the existing `logistics:assign`. An operator, other admin roles and other roles are refused
(`Only supervisors and managers can assign riders.` / the desk errors); staff only see their warehouse (`This rider belongs to another warehouse.`); an admin names the warehouse
or a rider (`Choose a warehouse.`). `asOf` moves the clock outside production (tests).

### The assign modal and the Riders page

`logistics:riders { taskId }` (the modal's list) and `warehouse:riders` keep every old field and add per rider: `onShift`, `shift` (`on|break|off`), `bag` (`"7/12"`),
`bagLoad`, `bagCapacity`, `vehicleType`, and (task given) `distanceKm` + `distanceFrom` (`position|last_stop`) to where the task is collected, and `lastSeenSeconds`
(null = never shared). Where a task is collected: the seller pin for `pickup` / `express`, the customer pin for `return_pickup`, the sending warehouse for the other legs.
`logistics:riders` is still the riders that may run the task; the new fields are information, nothing is refused because of them.

### The rider app

`rider:assignment` adds `bag { load, capacity, label, vehicleType }` (omitted by a server that does not know it); `rider:tasks` rows add `boxes` and `boxCodes`.
Old fields are unchanged (`rider:tasks` is still a plain array).

## 6. The rider notice

One per batch, `type: 'task'` (the rider task push category), `entityId` the first leg given, extra `{ view: 'active', kind: 'pickup', count }`:
**"2 pickups near you were added to your round"** / **"2 enlèvements près de vous ont été ajoutés à votre tournée"** (singular: "1 pickup near you was added to your round" /
"1 enlèvement près de vous a été ajouté à votre tournée"), title "Pickups near you" / "Enlèvements près de vous". French is authored with the notice (`fr`) and also in
`notifications/localize.ts` and the rider app's `notification_text.dart`.

## 7. Clients

- **Web (warehouse):** the assign modal shows each rider's shift, bag, distance and last seen (nearest first, switchable), warns on an off-shift rider or a full bag
  (never blocks). The Riders page has Shift and Bag columns and "Suggested pickups" with one-click Assign; the Desk's pickup tab and a rider's page show the same panel.
  Settings: rule (least busy / nearest rider), radius, bag size per vehicle. English and French.
- **Rider app:** the Active list is grouped "To pick up" (legs not yet collected that start at a seller or a customer) / "To deliver"; an optional "Nearest first" chip sorts
  each group by distance from the phone (the shared position, else one GPS read when location is already allowed; nothing is enforced); "Round map" (with a Maps key) shows
  the rider and every open stop (green = pick up, red = deliver) with the stops listed nearest first; the bag pill reads `Bag 7/12` (live from the queue, size from `rider:assignment`),
  red and "Bag full" at capacity. English and French.

## 8. Errors (French in the catalogues)

`Return-trip radius (km) must be a number between 0.5 and 50.`, `Bag capacity must be a whole number between 1 and 1000.`,
`Bag capacity must give a number of parcels per vehicle type.`, `Bag capacity: unknown vehicle type "x".`, `Auto-assignment rule must be one of: least_busy, near_rider.`,
`only must list steps from: 'aged', 'assign', 'split', 'return_trip'.`

## 9. Constraint sites and exports

`ReturnTripService` (`return-trip.service.ts`: `states`, `nearestFor`, `withRoom`, `suggestions`, `pickupsFor`, `factsFor`, `factsOfRiders`, `bagOf`, `codesOf`, `boxesOf`),
pure rules `return-trip-rules.ts` (`pickNearest`, `suggestFor`, `distanceFor`, `bagLoad`, `bagCapacityOf`, `isReadyToAssign`, `usesNearRider`, `lastStopOf`),
`LogisticsService.autoAssign / returnTripSweep / onRiderFinished`, `WarehouseOpsGateway.pickupSuggestions`. Tests: `return-trip-rules.spec.ts`, `return-trip.service.spec.ts`,
`test/return-trip-smoke.cjs`; web `src/lib/return-trip*.test.mjs`; rider app `test/round_test.dart`.
